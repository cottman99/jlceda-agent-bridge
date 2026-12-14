import {
  BUS_TOPIC_COMMAND,
  BUS_TOPIC_STATE,
  deliverContext,
  loadBridgeSettings,
  openHudIFrame,
  saveBridgeSettings,
  testRuntimeConnection,
} from './bridge';
import {
  blobToBase64,
  formatError,
  getEda,
  getEdaVersion,
  logDebug,
  safeAsync,
  safeCall,
  showToast,
} from './env';
import { registerExternalApis } from './external_api';
import { extractLibraryContext } from './extractors/library';
import { extractPcbContext } from './extractors/pcb';
import { extractSchematicContext } from './extractors/schematic';
import { formatContextBundle } from './formatter';
import {
  hasV5RightClickSupport,
  registerCopyShortcut,
  registerNativeRightClickMenus,
} from './menus';
import type {
  BridgeSettings,
  CaptureOptions,
  DeliveryResult,
  EdaHost,
  EditorDomain,
  ExtractedContext,
  FormattedContextBundle,
  HudCommandMessage,
  HudPayloadMessage,
  HudStateMessage,
  MenuRegistrationReport,
  SelectionBadgeInfo,
} from './types';

export const EXTENSION_VERSION = '0.6.3';

const SYMBOL_DOC_TYPES = new Set<number>([2, 7, 17, 18, 19, 20, 21, 22, 25, 32]);
const SCH_DOC_TYPES = new Set<number>([1, 8, 9]);
const PCB_DOC_TYPES = new Set<number>([3]);
const PCB_PREVIEW_DOC_TYPES = new Set<number>([12, 15]);
const FOOTPRINT_DOC_TYPES = new Set<number>([4]);

interface ExtensionRuntimeState {
  activated: boolean;
  busSubscribed: boolean;
  lastPayload?: HudPayloadMessage;
  lastSelection: SelectionBadgeInfo;
  lastMenuReport?: MenuRegistrationReport;
  initialHudTab: 'main' | 'settings';
  lastBadgeRefreshMs: number;
}

const runtimeState: ExtensionRuntimeState = {
  activated: false,
  busSubscribed: false,
  lastSelection: {
    domain: 'project',
    documentName: '未打开文档',
    pillText: '就绪 · 点击 Copy for AI 捕获当前选区',
    count: 0,
    updatedAt: new Date(0).toISOString(),
  },
  initialHudTab: 'main',
  lastBadgeRefreshMs: 0,
};

export function resetRuntimeStateForTesting(): void {
  runtimeState.activated = false;
  runtimeState.busSubscribed = false;
  runtimeState.lastPayload = undefined;
  runtimeState.lastMenuReport = undefined;
  runtimeState.initialHudTab = 'main';
  runtimeState.lastBadgeRefreshMs = 0;
}

function describeDocumentType(docType: number | undefined): {
  domain: EditorDomain;
  label: string;
} {
  if (docType === undefined) return { domain: 'project', label: 'unknown' };
  if (SCH_DOC_TYPES.has(docType)) return { domain: 'sch', label: `schematic(${docType})` };
  if (SYMBOL_DOC_TYPES.has(docType)) return { domain: 'symbol', label: `symbol(${docType})` };
  if (PCB_DOC_TYPES.has(docType)) return { domain: 'pcb', label: `pcb(${docType})` };
  if (PCB_PREVIEW_DOC_TYPES.has(docType)) {
    return { domain: 'project', label: docType === 15 ? 'pcb_3d_preview(15)' : 'pcb_2d_preview(12)' };
  }
  if (FOOTPRINT_DOC_TYPES.has(docType)) return { domain: 'footprint', label: `footprint(${docType})` };
  if (docType === -1) return { domain: 'project', label: 'home' };
  if (docType === 0) return { domain: 'project', label: 'blank' };
  if (docType === 5) return { domain: 'project', label: 'project' };
  return { domain: 'project', label: `doc(${docType})` };
}

async function resolveActiveDocMeta(host: EdaHost): Promise<{
  doc?: IDMT_EditorDocumentItem;
  domain: EditorDomain;
  docTypeLabel: string;
  projectUuid?: string;
  projectName?: string;
  documentName?: string;
  boardName?: string;
}> {
  const [doc, projectInfo] = await Promise.all([
    safeAsync(() => host.dmt_SelectControl?.getCurrentDocumentInfo?.() ?? Promise.resolve(undefined), undefined),
    safeAsync(() => host.dmt_Project?.getCurrentProjectInfo?.() ?? Promise.resolve(undefined), undefined),
  ]);

  const { domain, label } = describeDocumentType(doc?.documentType as number | undefined);
  const projectUuid = projectInfo?.uuid ?? doc?.parentProjectUuid;
  const projectName = projectInfo?.friendlyName || projectInfo?.name;

  let documentName: string | undefined;
  let boardName: string | undefined;

  if (domain === 'sch') {
    const [pageInfo, schInfo] = await Promise.all([
      safeAsync(() => host.dmt_Schematic?.getCurrentSchematicPageInfo?.() ?? Promise.resolve(undefined), undefined),
      safeAsync(() => host.dmt_Schematic?.getCurrentSchematicInfo?.() ?? Promise.resolve(undefined), undefined),
    ]);
    documentName = pageInfo?.name || schInfo?.name || 'Schematic';
    boardName = schInfo?.name;
  } else if (domain === 'pcb') {
    const pcbInfo = await safeAsync(
      () => host.dmt_Pcb?.getCurrentPcbInfo?.() ?? Promise.resolve(undefined),
      undefined,
    );
    documentName = pcbInfo?.name || 'PCB';
    boardName = pcbInfo?.parentBoardName || pcbInfo?.name;
  } else if (domain === 'symbol') {
    documentName = 'Symbol';
  } else if (domain === 'footprint') {
    documentName = 'Footprint';
  } else {
    documentName = projectName || 'Workspace';
  }

  return {
    doc,
    domain,
    docTypeLabel: label,
    projectUuid,
    projectName,
    documentName,
    boardName,
  };
}

export async function captureCurrentContext(
  host: EdaHost,
  options: CaptureOptions = {},
): Promise<FormattedContextBundle> {
  const meta = await resolveActiveDocMeta(host);
  let extracted: ExtractedContext | undefined;

  if (options.preferLibrary) {
    extracted = await extractLibraryContext(host, {
      projectUuid: meta.projectUuid,
      projectName: meta.projectName,
    });
    if (!extracted) {
      throw new Error('请在底部库中重新选择有效的器件行，再复制。');
    }
  }

  if (!extracted) {
    if (meta.domain === 'sch' || meta.domain === 'symbol') {
      extracted = await extractSchematicContext(
        host,
        {
          uuid: meta.doc?.uuid,
          name: meta.documentName,
          documentType: meta.docTypeLabel,
          projectUuid: meta.projectUuid,
          projectName: meta.projectName,
          boardName: meta.boardName,
          tabId: meta.doc?.tabId,
          isSymbolEditor: meta.domain === 'symbol',
        },
        options,
      );
    } else if (meta.domain === 'pcb' || meta.domain === 'footprint') {
      extracted = await extractPcbContext(
        host,
        {
          uuid: meta.doc?.uuid,
          name: meta.documentName,
          documentType: meta.docTypeLabel,
          projectUuid: meta.projectUuid,
          projectName: meta.projectName,
          boardName: meta.boardName,
          tabId: meta.doc?.tabId,
          isFootprintEditor: meta.domain === 'footprint',
        },
        options,
      );
    } else {
      extracted = await extractLibraryContext(host, {
        projectUuid: meta.projectUuid,
        projectName: meta.projectName,
      });
    }
  }

  // If user captured a blank canvas overview while a bottom-panel library item is highlighted,
  // do NOT silently hijack the overview with stale library state, but surface a clear hint.
  if (
    extracted &&
    !options.preferLibrary &&
    extracted.selection.count === 0 &&
    (extracted.sch?.kind === 'sch_overview' || extracted.pcb?.kind === 'pcb_overview')
  ) {
    const libRow = await safeAsync(
      () => host.lib_SelectControl?.getSelectedLibraryRowInfo?.() ?? Promise.resolve(undefined),
      undefined,
    );
    if (libRow?.uuid) {
      extracted.warnings.push(
        'Canvas selection is empty (captured sheet/board overview). A bottom-panel library item is also selected; use "Copy for AI (底部库选中项)" to capture that library item explicitly.',
      );
    }
  }

  if (!extracted) {
    extracted = {
      scope: 'project',
      target: {
        project_uuid: meta.projectUuid,
        project_name: meta.projectName,
        document_uuid: meta.doc?.uuid,
        document_name: meta.documentName || 'Workspace',
        document_type: meta.docTypeLabel,
        editor_domain: 'project',
        tab_id: meta.doc?.tabId,
        eda_version: getEdaVersion(host),
        is_client: safeCall(() => Boolean(host.sys_Environment?.isClient?.()), false),
      },
      selection: {
        kind: 'project_idle',
        count: 0,
        primitive_ids: [],
        designators: [],
        nets: [],
        items_summary: meta.projectName
          ? `Project ${meta.projectName} (no active canvas selection)`
          : 'No active SCH/PCB/Library selection',
      },
      warnings: [],
    };
  }

  if (options.includeImage && host.dmt_EditorControl?.getCurrentRenderedAreaImage) {
    const imgBlob = await safeAsync(
      () => host.dmt_EditorControl!.getCurrentRenderedAreaImage(meta.doc?.tabId),
      undefined,
    );
    const b64 = await safeAsync(() => blobToBase64(imgBlob), undefined);
    if (b64) {
      extracted.imagePngBase64 = b64;
    } else {
      extracted.warnings.push('Viewport image capture returned empty blob.');
    }
  }

  const bundle = formatContextBundle(extracted);
  runtimeState.lastSelection = buildBadgeFromExtracted(extracted);
  return bundle;
}

function buildBadgeFromExtracted(extracted: ExtractedContext): SelectionBadgeInfo {
  const domain = extracted.target.editor_domain;
  const documentName = extracted.target.document_name || 'Design';
  const count = extracted.selection.count;
  let pillText = '';

  if (extracted.library) {
    const cNum = extracted.library.supplierId ? ` · ${extracted.library.supplierId}` : '';
    pillText = `LIB · ${extracted.library.name}${cNum}`;
  } else if (extracted.sch) {
    if (extracted.sch.kind === 'symbol_editor') {
      pillText = `SYM · ${extracted.sch.symbolPins.length} 引脚`;
    } else if (extracted.sch.kind === 'sch_overview') {
      pillText = `SCH · ${documentName} (图页总览)`;
    } else {
      pillText = `SCH · ${extracted.sch.components.length} 器件 · ${extracted.sch.nets.length} 网络`;
    }
  } else if (extracted.pcb) {
    if (extracted.pcb.kind === 'footprint_editor') {
      pillText = `FP · ${extracted.pcb.pads.length} 焊盘`;
    } else if (extracted.pcb.kind === 'pcb_overview') {
      pillText = `PCB · ${documentName} (板级总览)`;
    } else if (extracted.pcb.tracks.length > 0) {
      const t = extracted.pcb.tracks[0];
      const len = t.entireTrackLengthMm ?? t.netTotalLengthMm ?? t.segmentLengthMm;
      pillText = `PCB · ${t.net || 'Track'} (${len}mm)`;
    } else {
      pillText = `PCB · ${extracted.pcb.components.length} 器件 · ${extracted.pcb.nets.length} 网络`;
    }
  } else {
    pillText = `PROJECT · ${documentName}`;
  }

  return {
    domain,
    documentName,
    pillText,
    count,
    updatedAt: new Date().toISOString(),
  };
}

async function computeQuickSelectionBadge(host: EdaHost): Promise<SelectionBadgeInfo> {
  const meta = await resolveActiveDocMeta(host);
  const nowIso = new Date().toISOString();

  if (meta.domain === 'sch' || meta.domain === 'symbol') {
    const ids = await safeAsync(
      () => host.sch_SelectControl?.getAllSelectedPrimitives_PrimitiveId?.() ?? Promise.resolve([]),
      [] as string[],
    );
    return {
      domain: meta.domain,
      documentName: meta.documentName || 'Schematic',
      pillText:
        ids.length > 0
          ? `${meta.domain === 'symbol' ? 'SYM' : 'SCH'} · 已选 ${ids.length} 图元`
          : `${meta.domain === 'symbol' ? 'SYM' : 'SCH'} · ${meta.documentName || '图页'} (空选区)`,
      count: ids.length,
      updatedAt: nowIso,
    };
  }

  if (meta.domain === 'pcb' || meta.domain === 'footprint') {
    const ids = await safeAsync(
      () => host.pcb_SelectControl?.getAllSelectedPrimitives_PrimitiveId?.() ?? Promise.resolve([]),
      [] as string[],
    );
    return {
      domain: meta.domain,
      documentName: meta.documentName || 'PCB',
      pillText:
        ids.length > 0
          ? `${meta.domain === 'footprint' ? 'FP' : 'PCB'} · 已选 ${ids.length} 图元`
          : `${meta.domain === 'footprint' ? 'FP' : 'PCB'} · ${meta.documentName || '板图'} (空选区)`,
      count: ids.length,
      updatedAt: nowIso,
    };
  }

  const libRow = await safeAsync(
    () => host.lib_SelectControl?.getSelectedLibraryRowInfo?.() ?? Promise.resolve(undefined),
    undefined,
  );
  if (libRow?.uuid) {
    return {
      domain: 'library',
      documentName: libRow.uuid,
      pillText: `LIB · 已选库项`,
      count: 1,
      updatedAt: nowIso,
    };
  }

  return {
    domain: 'project',
    documentName: meta.documentName || 'Workspace',
    pillText: `就绪 · ${meta.documentName || '打开原理图/PCB/器件库'}`,
    count: 0,
    updatedAt: nowIso,
  };
}

function publishHudState(host: EdaHost): void {
  const settings = loadBridgeSettings(host);
  const stateMsg: HudStateMessage = {
    type: 'state',
    settings,
    selection: runtimeState.lastSelection,
    lastPayload: runtimeState.lastPayload,
    edaVersion: getEdaVersion(host),
    hasV5RightClickApi: hasV5RightClickSupport(host),
    initialTab: runtimeState.initialHudTab,
  };
  try {
    host.sys_MessageBus?.publish?.(BUS_TOPIC_STATE, stateMsg);
  } catch {
    // Ignore MessageBus failures outside extension host.
  }
}

async function handleThrottledSelectionUpdate(host: EdaHost): Promise<void> {
  const now = Date.now();
  if (now - runtimeState.lastBadgeRefreshMs < 250) {
    return;
  }
  runtimeState.lastBadgeRefreshMs = now;
  runtimeState.lastSelection = await computeQuickSelectionBadge(host);
  publishHudState(host);
}

function ensureHudCommandSubscription(host: EdaHost): void {
  if (runtimeState.busSubscribed || !host.sys_MessageBus?.subscribe) {
    return;
  }
  try {
    host.sys_MessageBus.subscribe(BUS_TOPIC_COMMAND, (msg: HudCommandMessage) => {
      void handleHudCommand(host, msg).catch((err) => showToast(host, formatError(err), 'error', 5));
    });
    runtimeState.busSubscribed = true;
  } catch {
    // Ignore subscription failures in non-extension contexts.
  }
}

async function handleHudCommand(host: EdaHost, msg: HudCommandMessage): Promise<void> {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.action) {
    case 'hud_ready': {
      runtimeState.lastSelection = await computeQuickSelectionBadge(host);
      publishHudState(host);
      runtimeState.initialHudTab = 'main';
      break;
    }
    case 'refresh_selection': {
      runtimeState.lastSelection = await computeQuickSelectionBadge(host);
      publishHudState(host);
      break;
    }
    case 'copy': {
      await runCopyWorkflow(host, { source: 'hud' });
      break;
    }
    case 'copy_image': {
      await runCopyWorkflow(host, { includeImage: true, source: 'hud' });
      break;
    }
    case 'copy_drc': {
      await runCopyWorkflow(host, { includeDrc: true, source: 'hud' });
      break;
    }
    case 'save_settings': {
      if (msg.settings) {
        const next: BridgeSettings = await saveBridgeSettings(host, msg.settings);
        showToast(host, 'Copy for AI 设置已保存', 'success', 3);
        if (next.autoRegisterRightClickMenus) {
          await runRegisterRightClickMenus(host, true);
        }
      }
      publishHudState(host);
      break;
    }
    case 'register_menus': {
      await runRegisterRightClickMenus(host, false);
      publishHudState(host);
      break;
    }
    case 'test_runtime': {
      const settings = { ...loadBridgeSettings(host), ...msg.settings };
      const res = await testRuntimeConnection(host, settings);
      showToast(host, res.note, res.reachable ? 'success' : 'warn', 4);
      publishHudState(host);
      break;
    }
  }
}

export async function runCopyWorkflow(
  host: EdaHost,
  options: CaptureOptions = {},
): Promise<DeliveryResult> {
  ensureHudCommandSubscription(host);
  const settings = loadBridgeSettings(host);
  const effectiveOptions: CaptureOptions = {
    ...options,
    includeDrc: options.includeDrc ?? settings.includeDrcByDefault,
  };

  const bundle = await captureCurrentContext(host, effectiveOptions);
  const { result, hudPayload } = await deliverContext(host, bundle, settings, {
    openHudOnConnected: false,
  });

  runtimeState.initialHudTab = 'main';
  runtimeState.lastPayload = hudPayload;
  publishHudState(host);

  if (result.mode === 'connected' && result.clipboardCopied) {
    showToast(host, `已复制 ${result.contextRef.label} (${result.contextRef.uri})`, 'success', 3);
  } else if (result.mode === 'connected') {
    showToast(
      host,
      `未复制卡片。${result.note}`,
      'warn',
      4,
    );
  } else if (settings.outputMode === 'connected') {
    showToast(host, `未复制卡片。${result.note}`, 'error', 6);
  } else {
    showToast(
      host,
      `独立模式 · 仅文本。${result.contextRef.label}（${bundle.estimatedTokens} tokens）`,
      'info',
      3,
    );
  }
  return result;
}

export async function runRegisterRightClickMenus(
  host: EdaHost,
  silent = false,
): Promise<MenuRegistrationReport> {
  const settings = loadBridgeSettings(host);
  const shortcut = await registerCopyShortcut(host, () => {
    void copyForAi();
  });
  const menuRes = await registerNativeRightClickMenus(host, {
    enableV4BottomLibraryMenu: settings.enableV4BottomLibraryMenu,
  });

  const report: MenuRegistrationReport = {
    shortcutRegistered: shortcut.ok,
    shortcutApi: shortcut.api,
    ...menuRes,
  };
  runtimeState.lastMenuReport = report;

  if (!silent) {
    if (report.permissionBlocked) {
      showToast(
        host,
        '右键菜单注册需要开启「外部交互权限」，当前可继续使用顶部菜单、Ctrl+Shift+C 与悬浮 HUD。',
        'warn',
        5,
      );
    } else if (report.totalRightClickHooks > 0) {
      showToast(
        host,
        `已注册 ${report.totalRightClickHooks} 个原生右键菜单项（SCH:${report.schHooksRegistered} PCB:${report.pcbHooksRegistered} LIB:${report.sysHooksRegistered}）`,
        'success',
        4,
      );
    } else if (!report.v5Supported) {
      showToast(
        host,
        '当前为 EDA V4.x 环境（原生画布右键 API 需 V5+）；已注册 Ctrl+Shift+C 快捷键与顶部菜单。',
        'info',
        4,
      );
    }
  }

  return report;
}

function wireLiveEvents(host: EdaHost): void {
  // Subscribe ONLY to selection change events (never 'all', which fires on every PCB mouse move!).
  for (const evType of ['selected', 'clearSelected'] as const) {
    try {
      host.sch_Event?.addMouseEventListener?.(
        `jlceda_copy_for_ai_sch_${evType}`,
        evType as ESCH_MouseEventType,
        () => {
          void handleThrottledSelectionUpdate(host);
        },
      );
    } catch {
      // Expected when invoked outside extension event sandbox.
    }

    try {
      host.pcb_Event?.addMouseEventListener?.(
        `jlceda_copy_for_ai_pcb_${evType}`,
        evType as EPCB_MouseEventType,
        () => {
          void handleThrottledSelectionUpdate(host);
        },
      );
    } catch {
      // Expected when invoked outside extension event sandbox.
    }
  }

  try {
    host.dmt_Event?.addEditorTabEventListener?.(
      'jlceda_copy_for_ai_tab_toggle',
      'toggle' as EDMT_EditorTabEventType,
      () => {
        void handleThrottledSelectionUpdate(host);
      },
    );
  } catch {
    // Ignore unsupported event hooks cleanly.
  }
}

// ---------- Official JLCEDA Pro Extension Exports ----------

export function activate(_status?: 'onStartupFinished', _arg?: string): void {
  let host: EdaHost;
  try {
    host = getEda();
  } catch {
    return;
  }
  if (runtimeState.activated) {
    return;
  }
  runtimeState.activated = true;

  ensureHudCommandSubscription(host);
  wireLiveEvents(host);

  registerExternalApis(host, {
    captureCurrent: (opts) => captureCurrentContext(host, opts),
    getStatus: () => ({
      version: EXTENSION_VERSION,
      edaVersion: getEdaVersion(host),
      mode: runtimeState.lastPayload?.mode ?? loadBridgeSettings(host).outputMode,
      hasV5RightClickApi: hasV5RightClickSupport(host),
      lastContextUri: runtimeState.lastPayload?.contextRef.uri,
      menuReport: runtimeState.lastMenuReport,
    }),
  });

  // Always register Ctrl+Shift+C shortcut (zero external permission needed).
  void registerCopyShortcut(host, () => {
    void copyForAi();
  });

  // Only attempt native right-click menu registration on startup when user explicitly enabled it.
  const settings = loadBridgeSettings(host);
  if (settings.autoRegisterRightClickMenus) {
    void runRegisterRightClickMenus(host, true);
  }

  logDebug(host, `Activated jlceda-copy-for-ai v${EXTENSION_VERSION} (EDA ${getEdaVersion(host)})`);
}

export async function copyForAi(): Promise<DeliveryResult> {
  const host = getEda();
  try {
    return await runCopyWorkflow(host, { source: 'menu' });
  } catch (err) {
    showToast(host, `Copy for AI 失败: ${formatError(err)}`, 'error', 4);
    throw err;
  }
}

export async function copyForAiLibrary(): Promise<DeliveryResult> {
  const host = getEda();
  try {
    return await runCopyWorkflow(host, { preferLibrary: true, source: 'right_click' });
  } catch (err) {
    showToast(host, `Copy for AI (器件库) 失败: ${formatError(err)}`, 'error', 4);
    throw err;
  }
}

export async function copyForAiWithImage(): Promise<DeliveryResult> {
  const host = getEda();
  try {
    return await runCopyWorkflow(host, { includeImage: true, source: 'menu' });
  } catch (err) {
    showToast(host, `Copy for AI (+截图) 失败: ${formatError(err)}`, 'error', 4);
    throw err;
  }
}

export async function copyForAiWithDrc(): Promise<DeliveryResult> {
  const host = getEda();
  try {
    return await runCopyWorkflow(host, { includeDrc: true, source: 'menu' });
  } catch (err) {
    showToast(host, `Copy for AI (+DRC) 失败: ${formatError(err)}`, 'error', 4);
    throw err;
  }
}

export async function openHud(): Promise<boolean> {
  const host = getEda();
  ensureHudCommandSubscription(host);
  runtimeState.initialHudTab = 'main';
  runtimeState.lastSelection = await computeQuickSelectionBadge(host);
  const opened = await openHudIFrame(host);
  publishHudState(host);
  return opened;
}

export async function openSettings(): Promise<boolean> {
  const host = getEda();
  ensureHudCommandSubscription(host);
  runtimeState.initialHudTab = 'settings';
  runtimeState.lastSelection = await computeQuickSelectionBadge(host);
  const opened = await openHudIFrame(host);
  publishHudState(host);
  return opened;
}

export async function registerRightClickMenus(): Promise<MenuRegistrationReport> {
  const host = getEda();
  return runRegisterRightClickMenus(host, false);
}
