import { formatError, isExternalPermissionError, safeAsync } from './env';
import type {
  BridgeSettings,
  DeliveryResult,
  EdaHost,
  FormattedContextBundle,
  HudPayloadMessage,
} from './types';
import { DEFAULT_BRIDGE_SETTINGS } from './types';

export const HUD_IFRAME_ID = 'jlceda-copy-for-ai-hud';
export const HUD_HTML_PATH = '/iframe/hud.html';
export const BUS_TOPIC_PAYLOAD = 'jlceda_copy_for_ai:payload';
export const BUS_TOPIC_STATE = 'jlceda_copy_for_ai:state';
export const BUS_TOPIC_COMMAND = 'jlceda_copy_for_ai:command';

const STORAGE_KEY_SETTINGS = 'jlceda_copy_for_ai_settings_v1';

export function loadBridgeSettings(host: EdaHost): BridgeSettings {
  try {
    const allConfigs = host.sys_Storage?.getExtensionAllUserConfigs?.();
    const raw = allConfigs?.[STORAGE_KEY_SETTINGS];
    if (raw && typeof raw === 'object') {
      return {
        ...DEFAULT_BRIDGE_SETTINGS,
        ...raw,
      };
    }
    if (typeof raw === 'string') {
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_BRIDGE_SETTINGS,
        ...parsed,
      };
    }
  } catch {
    // Fall back to safe zero-permission defaults.
  }
  return { ...DEFAULT_BRIDGE_SETTINGS };
}

export async function saveBridgeSettings(
  host: EdaHost,
  patch: Partial<BridgeSettings>,
): Promise<BridgeSettings> {
  const current = loadBridgeSettings(host);
  const next: BridgeSettings = {
    ...current,
    ...patch,
    runtimeUrl: (patch.runtimeUrl ?? current.runtimeUrl ?? DEFAULT_BRIDGE_SETTINGS.runtimeUrl)
      .trim()
      .replace(/\/+$/, ''),
    runtimeToken: (patch.runtimeToken ?? current.runtimeToken ?? '').trim(),
    runtimeStateFile: (patch.runtimeStateFile ?? current.runtimeStateFile ?? '').trim(),
  };

  const existing = host.sys_Storage?.getExtensionAllUserConfigs?.() ?? {};
  const ok = await host.sys_Storage?.setExtensionAllUserConfigs?.({
    ...existing,
    [STORAGE_KEY_SETTINGS]: next,
  });
  if (!ok) throw new Error('嘉立创未保存设置，请检查扩展权限后重试');

  return next;
}

export interface DiscoveredRuntime {
  url: string;
  token: string;
  source: 'settings' | 'vnext-server.json';
}

export async function discoverRuntimeConfig(
  host: EdaHost,
  settings: BridgeSettings,
): Promise<DiscoveredRuntime | undefined> {
  const file = settings.runtimeStateFile?.trim();
  if (!file && settings.runtimeUrl && settings.runtimeToken) {
    return {
      url: settings.runtimeUrl.replace(/\/+$/, ''),
      token: settings.runtimeToken,
      source: 'settings',
    };
  }

  // Only attempt filesystem auto-discovery when explicitly enabled (requires External Interaction Permission).
  if ((!file && !settings.autoDiscoverRuntime) || !host.sys_FileSystem?.readFileFromFileSystem) {
    return undefined;
  }

  const candidatePaths: string[] = [];
  const pushUnique = (p: string | undefined) => {
    if (p && !candidatePaths.includes(p)) candidatePaths.push(p);
  };

  // Derive absolute user-home candidates on Windows/macOS/Linux from JLCEDA filesystem helpers
  // because JLCEDA's sys_FileSystem.readFileFromFileSystem does not expand `~` on Windows.
  const docsPath = await safeAsync<string | undefined>(
    () => host.sys_FileSystem?.getDocumentsPath?.() ?? Promise.resolve(undefined),
    undefined,
  );
  if (typeof docsPath === 'string' && docsPath.trim()) {
    const normalized = docsPath.trim().replace(/[\\/]+$/, '');
    const parent = normalized.replace(/[\\/][^\\/]+$/, '');
    if (parent && parent !== normalized) {
      const sep = parent.includes('\\') ? '\\' : '/';
      pushUnique(`${parent}${sep}.eda-bridge-runtime${sep}vnext-server.json`);
    }
    const winUserMatch = normalized.match(/^([A-Za-z]:[\\/]Users[\\/][^\\/]+)/i);
    if (winUserMatch) {
      pushUnique(`${winUserMatch[1]}\\.eda-bridge-runtime\\vnext-server.json`);
    }
  }
  const edaPath = await safeAsync<string | undefined>(
    () => host.sys_FileSystem?.getEdaPath?.() ?? Promise.resolve(undefined),
    undefined,
  );
  if (typeof edaPath === 'string') {
    const winUserMatch = edaPath.match(/^([A-Za-z]:[\\/]Users[\\/][^\\/]+)/i);
    if (winUserMatch) {
      pushUnique(`${winUserMatch[1]}\\.eda-bridge-runtime\\vnext-server.json`);
    }
  }
  pushUnique('~/.eda-bridge-runtime/vnext-server.json');
  pushUnique('.eda-bridge-runtime/vnext-server.json');

  // A user-specified pairing file must never silently select another running server.
  if (file && !/^(?:[a-z]:[\\/]|\/(?!\/)).+[/\\](?:jlceda-codex|vnext-server)\.json$/i.test(file)) {
    return undefined;
  }
  for (const uri of file ? [file] : candidatePaths) {
    try {
      const file = await host.sys_FileSystem.readFileFromFileSystem(uri);
      if (!file || typeof file.text !== 'function') continue;
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const urlRaw =
        parsed.api_url ??
        parsed.url ??
        parsed.base_url ??
        (parsed.port ? `http://127.0.0.1:${String(parsed.port)}` : undefined);
      const tokenRaw = parsed.token ?? parsed.bearer_token ?? parsed.auth_token;
      if (typeof urlRaw === 'string' && typeof tokenRaw === 'string' && tokenRaw.trim()
          && /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(urlRaw)) {
        return {
          url: urlRaw.replace(/\/+$/, ''),
          token: tokenRaw.trim(),
          source: 'vnext-server.json',
        };
      }
    } catch (err) {
      if (isExternalPermissionError(err)) {
        break;
      }
      // Continue trying remaining candidate paths if this specific path does not exist.
    }
  }

  return undefined;
}

export async function openHudIFrame(host: EdaHost): Promise<boolean> {
  if (!host.sys_IFrame?.openIFrame) {
    return false;
  }
  if (
    typeof host.sys_IFrame.isIFrameAlreadyExist === 'function' &&
    typeof host.sys_IFrame.showIFrame === 'function'
  ) {
    const exists = await safeAsync(
      () => Promise.resolve(host.sys_IFrame!.isIFrameAlreadyExist!(HUD_IFRAME_ID)),
      false,
    );
    if (exists) {
      const shown = await safeAsync(
        () => Promise.resolve(host.sys_IFrame!.showIFrame!(HUD_IFRAME_ID)),
        false,
      );
      if (shown) return true;
    }
  }
  return safeAsync(
    () =>
      host.sys_IFrame!.openIFrame(HUD_HTML_PATH, 360, 270, HUD_IFRAME_ID, {
        title: 'Copy for AI',
        grayscaleMask: false,
        minimizeButton: true,
        maximizeButton: false,
      }),
    false,
  );
}

export function publishHudPayload(host: EdaHost, payload: HudPayloadMessage): void {
  try {
    host.sys_MessageBus?.publish?.(BUS_TOPIC_PAYLOAD, payload);
  } catch {
    // Ignore MessageBus errors in standalone unit tests.
  }
}

export async function testRuntimeConnection(
  host: EdaHost,
  settings: BridgeSettings,
): Promise<{ reachable: boolean; note: string }> {
  const runtime = await discoverRuntimeConfig(host, settings);
  if (!runtime) {
    return {
      reachable: false,
      note: '未找到本地 Runtime。请检查配对文件路径、外部交互权限并打开 Codex',
    };
  }
  if (!host.sys_ClientUrl?.request) {
    return { reachable: false, note: 'sys_ClientUrl 不可用' };
  }
  try {
    const resp = await host.sys_ClientUrl.request(`${runtime.url}/v1/contexts?limit=1`, 'GET', undefined, {
      headers: {
        Authorization: `Bearer ${runtime.token}`,
      },
    });
    if (resp && resp.ok) {
      return { reachable: true, note: `已连接 ${runtime.url}` };
    }
    return {
      reachable: false,
      note: `Runtime 返回 HTTP ${resp?.status ?? 'error'}`,
    };
  } catch (err) {
    if (isExternalPermissionError(err)) {
      return {
        reachable: false,
        note: '请在扩展管理器中开启「外部交互权限」以连接本地 EDA Bridge Runtime',
      };
    }
    return {
      reachable: false,
      note: `无法连接 ${runtime.url}: ${formatError(err)}`,
    };
  }
}

async function writeAtomicBackupIfConfigured(
  host: EdaHost,
  settings: BridgeSettings,
  bundle: FormattedContextBundle,
): Promise<boolean> {
  const backupPath = settings.atomicBackupPath?.trim();
  if (!backupPath || !host.sys_FileSystem?.saveFileToFileSystem) {
    return false;
  }
  try {
    const json = JSON.stringify(bundle.contextRef, null, 2);
    const data =
      typeof Blob !== 'undefined'
        ? new Blob([json], { type: 'application/json' })
        : (json as unknown as Blob);
    return Boolean(
      await host.sys_FileSystem.saveFileToFileSystem(
        backupPath,
        data,
        `context-${bundle.contextRef.id}.json`,
      ),
    );
  } catch {
    return false;
  }
}

export async function deliverContext(
  host: EdaHost,
  bundle: FormattedContextBundle,
  settings: BridgeSettings,
  options: { openHudOnConnected?: boolean } = {},
): Promise<{ result: DeliveryResult; hudPayload: HudPayloadMessage }> {
  const copiedAt = new Date().toISOString();
  const shouldTryConnected = settings.outputMode !== 'standalone';
  const runtime = shouldTryConnected ? await discoverRuntimeConfig(host, settings) : undefined;

  let deliveredToRuntime = false;
  let clipboardCopied = false;
  let copyLink: string | undefined;
  let backupWritten = false;
  let deliveryNote = '';

  if (runtime && host.sys_ClientUrl?.request) {
    const postUrl = `${runtime.url}/v1/contexts`;
    const bodyPayload = {
      ...bundle.contextRef,
      copy_to_clipboard: true,
    };

    try {
      const resp = await host.sys_ClientUrl.request(
        postUrl,
        'POST',
        JSON.stringify(bodyPayload),
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${runtime.token}`,
          },
        },
      );

      if (resp && resp.ok) {
        let respData: Record<string, unknown> = {};
        try {
          if (typeof resp.json === 'function') {
            respData = (await resp.json()) as Record<string, unknown>;
          } else if (typeof resp.text === 'function') {
            respData = JSON.parse(await resp.text()) as Record<string, unknown>;
          }
        } catch {
          throw new Error('Runtime 响应不是 JSON');
        }
        if (respData.id !== bundle.contextRef.id || respData.uri !== bundle.contextRef.uri) {
          throw new Error('Runtime 未确认当前选区 ID');
        }
        deliveredToRuntime = true;
        clipboardCopied = respData.clipboard_copied === true;
        copyLink =
          typeof respData.copy_link === 'string' && respData.copy_link
            ? respData.copy_link
            : bundle.contextRef.markdown;
        deliveryNote = clipboardCopied
          ? `已写入原生双格式剪贴板 (${bundle.contextRef.uri})`
          : 'Runtime 已保存选区，但未确认剪贴板写入。请重新复制。';
        backupWritten = await writeAtomicBackupIfConfigured(host, settings, bundle);
      } else {
        deliveryNote = resp?.status === 400
          ? 'Runtime 返回 HTTP 400，请检查选区并将 Runtime 升级至 0.6.0a6.post1 或更高版本'
          : `Runtime 返回 HTTP ${resp?.status ?? 'error'}`;
      }
    } catch (err) {
      if (isExternalPermissionError(err)) {
        deliveryNote = '请在扩展管理器开启外部交互权限';
      } else {
        deliveryNote = `Runtime 连接失败 (${formatError(err)})，请检查配对文件和服务状态`;
      }
    }
  } else if (settings.outputMode === 'connected') {
    deliveryNote = '未找到配对文件或令牌，请检查外部交互权限并打开 Codex';
  } else {
    deliveryNote = `Standalone 零权限模式 · ${bundle.estimatedTokens} tokens`;
  }

  const mode: 'connected' | 'standalone' = deliveredToRuntime ? 'connected' : 'standalone';
  const hudPayload: HudPayloadMessage = {
    type: 'payload',
    mode,
    contextRef: bundle.contextRef,
    standaloneText: bundle.standaloneText,
    codexMentionHtml: bundle.codexMentionHtml,
    copiedAt,
    deliveryNote,
    runtimeReachable: deliveredToRuntime,
    clipboardCopied,
    copyLink,
    autoCopy: !clipboardCopied && settings.outputMode !== 'connected',
  };

  let hudOpened = false;
  if (mode === 'standalone' || !clipboardCopied || options.openHudOnConnected) {
    hudOpened = await openHudIFrame(host);
  }
  publishHudPayload(host, hudPayload);

  return {
    hudPayload,
    result: {
      mode,
      contextRef: bundle.contextRef,
      standaloneText: bundle.standaloneText,
      codexMentionHtml: bundle.codexMentionHtml,
      deliveredToRuntime,
      clipboardCopied,
      copyLink,
      backupWritten,
      hudOpened,
      note: deliveryNote,
    },
  };
}
