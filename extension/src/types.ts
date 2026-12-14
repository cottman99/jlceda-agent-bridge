export type EditorDomain =
  | 'sch'
  | 'symbol'
  | 'pcb'
  | 'footprint'
  | 'library'
  | 'project';

export type ContextScope =
  | 'selection'
  | 'design'
  | 'workspace'
  | 'project'
  | 'branch'
  | 'dds';

export type EdaPlatformId =
  | 'jlceda-sch'
  | 'jlceda-pcb'
  | 'jlceda-lib'
  | 'jlceda';

export interface ContextBBox {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
  unit: 'mil' | '10mil' | 'mm';
}

export interface ContextTarget {
  project_uuid?: string;
  project_name?: string;
  document_uuid?: string;
  document_name?: string;
  document_type: string;
  editor_domain: EditorDomain;
  board_name?: string;
  tab_id?: string;
  eda_version?: string;
  is_client?: boolean;
}

export interface ContextSelectionSummary {
  kind: string;
  count: number;
  primitive_ids: string[];
  designators: string[];
  nets: string[];
  bbox?: ContextBBox;
  items_summary: string;
}

export interface ContextSelectionItem {
  kind: string;
  id: string;
  name: string;
  [key: string]: unknown;
}

/**
 * Canonical `eda.context-ref/v1` payload synchronized with
 * `eda_bridge_runtime/context_store.py:validate_context_ref`.
 */
export interface EdaContextRefV1 {
  schema: 'eda.context-ref/v1';
  id: string;
  uri: string;
  label: string;
  markdown: string;
  eda: EdaPlatformId;
  eda_version: string | null;
  hostname: string;
  captured_at: string;
  scope: ContextScope;
  workspace_or_project: string;
  design_or_cellview: string;
  editor: string | null;
  session: Record<string, unknown>;
  selection: ContextSelectionItem[];
  branch_items: string[];
  bbox_uu: [number, number, number, number] | null;
  revision: Record<string, unknown> | null;
  summary: string;
  details: Record<string, unknown>;
}

export interface FormattedContextBundle {
  contextRef: EdaContextRefV1;
  fingerprint: string;
  standaloneText: string;
  codexMentionHtml: string;
  estimatedTokens: number;
}

export interface CaptureOptions {
  includeImage?: boolean;
  includeDrc?: boolean;
  preferLibrary?: boolean;
  source?: 'menu' | 'shortcut' | 'right_click' | 'hud' | 'external_api';
}

export interface BridgeSettings {
  outputMode: 'auto' | 'standalone' | 'connected';
  runtimeUrl: string;
  runtimeToken: string;
  runtimeStateFile?: string;
  autoDiscoverRuntime: boolean;
  autoRegisterRightClickMenus: boolean;
  enableV4BottomLibraryMenu: boolean;
  atomicBackupPath: string;
  includeDrcByDefault: boolean;
}

export const DEFAULT_BRIDGE_SETTINGS: BridgeSettings = {
  outputMode: 'auto',
  runtimeUrl: 'http://127.0.0.1:18765',
  runtimeToken: '',
  runtimeStateFile: '',
  autoDiscoverRuntime: false,
  autoRegisterRightClickMenus: false,
  enableV4BottomLibraryMenu: false,
  atomicBackupPath: '',
  includeDrcByDefault: false,
};

export interface SelectionBadgeInfo {
  domain: EditorDomain;
  documentName: string;
  pillText: string;
  count: number;
  updatedAt: string;
}

export interface HudPayloadMessage {
  type: 'payload';
  mode: 'standalone' | 'connected';
  contextRef: EdaContextRefV1;
  standaloneText: string;
  codexMentionHtml: string;
  copiedAt: string;
  deliveryNote: string;
  runtimeReachable: boolean;
  clipboardCopied?: boolean;
  copyLink?: string;
  autoCopy: boolean;
}

export interface HudStateMessage {
  type: 'state';
  settings: BridgeSettings;
  selection: SelectionBadgeInfo;
  lastPayload?: HudPayloadMessage;
  edaVersion: string;
  hasV5RightClickApi: boolean;
  initialTab: 'main' | 'settings';
}

export interface HudCommandMessage {
  action:
    | 'hud_ready'
    | 'copy'
    | 'copy_image'
    | 'copy_drc'
    | 'save_settings'
    | 'register_menus'
    | 'refresh_selection'
    | 'test_runtime';
  settings?: Partial<BridgeSettings>;
}

export type HudMessage = HudPayloadMessage | HudStateMessage;

// ---------- Extracted domain models ----------

export interface SchPinSummary {
  pinNumber: string;
  pinName: string;
  net?: string;
  pinType?: string;
  noConnected?: boolean;
  x?: number;
  y?: number;
}

export interface SchComponentSummary {
  primitiveId: string;
  designator: string;
  name?: string;
  componentType?: string;
  manufacturer?: string;
  manufacturerId?: string;
  supplier?: string;
  supplierId?: string;
  footprint?: string;
  x: number;
  y: number;
  net?: string;
  otherProperty?: Record<string, string | number | boolean>;
  pins: SchPinSummary[];
}

export interface SchNeighborSummary {
  designator: string;
  name?: string;
  sharedNets: string[];
  pinConnections: string[];
}

export interface SchWireSummary {
  primitiveId: string;
  net: string;
}

export interface SchDrcSummary {
  type: string;
  rule: string;
  net?: string;
  primitives: string[];
}

export interface SchSheetOverview {
  totalComponents: number;
  totalNets: number;
  icList: Array<{ designator: string; name?: string; supplierId?: string }>;
  powerNets: string[];
}

export interface SchExtractedData {
  kind: 'sch_selection' | 'sch_overview' | 'symbol_editor';
  components: SchComponentSummary[];
  wires: SchWireSummary[];
  nets: string[];
  neighbors: SchNeighborSummary[];
  symbolPins: SchPinSummary[];
  drcErrors: SchDrcSummary[];
  overview?: SchSheetOverview;
  bbox?: ContextBBox;
}

export interface PcbComponentSummary {
  primitiveId: string;
  designator: string;
  name?: string;
  footprint?: string;
  layer: string;
  xMm: number;
  yMm: number;
  rotation: number;
  manufacturerId?: string;
  supplierId?: string;
  padCount: number;
  nets: string[];
  bbox3dMm?: { dx: number; dy: number; dz: number };
}

export interface PcbPadSummary {
  primitiveId: string;
  padNumber: string;
  parentComponentId?: string;
  parentDesignator?: string;
  net?: string;
  layer: string;
  xMm: number;
  yMm: number;
  shape?: string;
  hole?: string;
  maskExpansion?: string;
}

export interface PcbTrackSummary {
  primitiveId: string;
  net: string;
  layer: string;
  widthMm: number;
  segmentLengthMm: number;
  entireTrackLengthMm?: number;
  entireTrackVias?: number;
  netTotalLengthMm?: number;
}

export interface PcbViaSummary {
  primitiveId: string;
  net: string;
  xMm: number;
  yMm: number;
  diameterMm: number;
  holeDiameterMm: number;
  viaType?: string;
}

export interface PcbPourOrRegionSummary {
  primitiveId: string;
  kind: 'pour' | 'region';
  name?: string;
  net?: string;
  layer: string;
  ruleTypes?: string[];
}

export interface PcbDiffPairSummary {
  name: string;
  positiveNet: string;
  negativeNet: string;
  positiveLengthMm?: number;
  negativeLengthMm?: number;
  deltaLengthMm?: number;
}

export interface PcbEqualLengthGroupSummary {
  name: string;
  nets: Array<{ net: string; lengthMm?: number }>;
  deltaLengthMm?: number;
}

export interface PcbStackupSummary {
  configName?: string;
  copperLayers: number;
  totalThicknessMm?: number;
  layerOrder: string[];
}

export interface PcbDrcSummary {
  ruleName: string;
  errorType: string;
  explanation?: string;
  xMm?: number;
  yMm?: number;
  obj1?: string;
  obj2?: string;
}

export interface PcbBoardOverview {
  copperLayers: number;
  componentCount: number;
  netCount: number;
  drcState?: string;
  drcTotalCount?: number;
}

export interface PcbExtractedData {
  positionFrame?: 'canvas' | 'data';
  bboxFrame?: 'data';
  kind: 'pcb_selection' | 'pcb_overview' | 'footprint_editor';
  components: PcbComponentSummary[];
  pads: PcbPadSummary[];
  tracks: PcbTrackSummary[];
  vias: PcbViaSummary[];
  poursAndRegions: PcbPourOrRegionSummary[];
  nets: string[];
  diffPairs: PcbDiffPairSummary[];
  equalLengthGroups: PcbEqualLengthGroupSummary[];
  stackup?: PcbStackupSummary;
  drcState?: string;
  drcViolations: PcbDrcSummary[];
  overview?: PcbBoardOverview;
  bbox?: ContextBBox;
}

export interface LibraryExtractedData {
  kind: 'library_item';
  libraryType: 'device' | 'symbol' | 'footprint' | 'other';
  uuid: string;
  libraryUuid?: string;
  name: string;
  description?: string;
  manufacturer?: string;
  manufacturerId?: string;
  supplier?: string;
  supplierId?: string;
  footprintName?: string;
  symbolName?: string;
  jlcCategory?: string;
  properties: Record<string, string | number | boolean>;
}

export interface ExtractedContext {
  scope: ContextScope;
  target: ContextTarget;
  selection: ContextSelectionSummary;
  sch?: SchExtractedData;
  pcb?: PcbExtractedData;
  library?: LibraryExtractedData;
  imagePngBase64?: string;
  warnings: string[];
}

export interface MenuRegistrationReport {
  shortcutRegistered: boolean;
  shortcutApi: 'v4.2-register' | 'v4.1-registerShortcutKey' | 'unavailable';
  v5Supported: boolean;
  schHooksRegistered: number;
  pcbHooksRegistered: number;
  sysHooksRegistered: number;
  v4BottomLibraryHooked: boolean;
  totalRightClickHooks: number;
  permissionBlocked: boolean;
  errors: string[];
}

export interface DeliveryResult {
  mode: 'connected' | 'standalone';
  contextRef: EdaContextRefV1;
  standaloneText: string;
  codexMentionHtml: string;
  deliveredToRuntime: boolean;
  clipboardCopied: boolean;
  copyLink?: string;
  backupWritten: boolean;
  hudOpened: boolean;
  note: string;
}

/**
 * Loose structural view of the host `eda` global so code compiles strictly with
 * `@jlceda/pro-api-types` while also accepting partial V4.1/V5 mocks in tests
 * and handling runtime-absent V5 namespaces safely.
 */
export type EdaHost = Partial<EDA> & Record<string, any>;
