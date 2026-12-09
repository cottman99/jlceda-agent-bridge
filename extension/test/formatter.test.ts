import { describe, expect, it } from 'vitest';
import { estimateTokens, formatContextBundle, sha256Hex } from '../src/formatter';
import type { EdaContextRefV1, ExtractedContext } from '../src/types';

function assertStrictContextRefV1(ref: EdaContextRefV1): void {
  expect(ref.schema).toBe('eda.context-ref/v1');
  expect(ref.id).toMatch(/^[a-z0-9]{6,16}$/);
  expect(ref.id).toHaveLength(6);
  expect(ref.uri).toBe(`eda://c/${ref.id}`);
  expect(ref.label.length).toBeGreaterThan(0);
  expect(ref.markdown).toBe(`[${ref.label}](${ref.uri})`);
  expect(['jlceda-sch', 'jlceda-pcb', 'jlceda-lib', 'jlceda']).toContain(ref.eda);
  expect(ref.eda_version === null || typeof ref.eda_version === 'string').toBe(true);
  expect(ref.hostname.length).toBeGreaterThan(0);
  expect(() => Date.parse(ref.captured_at)).not.toThrow();
  expect(Number.isNaN(Date.parse(ref.captured_at))).toBe(false);
  expect(['selection', 'design', 'workspace', 'project', 'branch', 'dds']).toContain(ref.scope);
  expect(typeof ref.workspace_or_project).toBe('string');
  expect(typeof ref.design_or_cellview).toBe('string');
  expect(ref.editor === null || typeof ref.editor === 'string').toBe(true);
  expect(typeof ref.session).toBe('object');
  expect(ref.session).not.toBeNull();
  expect(Array.isArray(ref.selection)).toBe(true);
  expect(Array.isArray(ref.branch_items)).toBe(true);
  expect(ref.bbox_uu === null || (Array.isArray(ref.bbox_uu) && ref.bbox_uu.length === 4)).toBe(true);
  expect(ref.revision === null || typeof ref.revision === 'object').toBe(true);
  expect(typeof ref.summary).toBe('string');
  expect(ref.summary.length).toBeGreaterThan(0);
  expect(typeof ref.details).toBe('object');
  expect(ref.details).not.toBeNull();
}

describe('Formatter & eda.context-ref/v1 contract', () => {
  it('computes standard SHA-256 hex digest without WebCrypto or Node crypto', () => {
    // Known FIPS 180-4 test vector for "abc"
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('emits all 20 required eda.context-ref/v1 fields, < 350 token summary, and Codex resourceMention HTML', () => {
    const extracted: ExtractedContext = {
      scope: 'selection',
      target: {
        project_uuid: 'proj-01',
        project_name: 'USB-PD-Board',
        document_uuid: 'pcb-01',
        document_name: 'MainBoard',
        document_type: 'pcb(3)',
        editor_domain: 'pcb',
        board_name: 'MainBoard',
        tab_id: 'tab-42',
        eda_version: '4.1.126',
        is_client: true,
      },
      selection: {
        kind: 'pcb_selection',
        count: 2,
        primitive_ids: ['tr_1', 'tr_2'],
        designators: [],
        nets: ['USB_DP', 'USB_DM'],
        bbox: { min_x: 0, min_y: 100, max_x: 1000, max_y: 200, unit: 'mil' },
        items_summary: '2 track',
      },
      pcb: {
        kind: 'pcb_selection',
        components: [],
        pads: [],
        tracks: [
          {
            primitiveId: 'tr_1',
            net: 'USB_DP',
            layer: 'Top',
            widthMm: 0.152,
            segmentLengthMm: 12.7,
            entireTrackLengthMm: 34.3,
            entireTrackVias: 2,
            netTotalLengthMm: 34.3,
          },
        ],
        vias: [],
        poursAndRegions: [],
        nets: ['USB_DP', 'USB_DM'],
        diffPairs: [
          {
            name: 'USB',
            positiveNet: 'USB_DP',
            negativeNet: 'USB_DM',
            positiveLengthMm: 34.3,
            negativeLengthMm: 34.12,
            deltaLengthMm: 0.18,
          },
        ],
        equalLengthGroups: [],
        stackup: {
          configName: 'JLC04161H-3313',
          copperLayers: 4,
          totalThicknessMm: 1.6,
          layerOrder: ['Top', 'In1', 'In2', 'Bot'],
        },
        drcViolations: [],
      },
      warnings: [],
    };

    const bundle = formatContextBundle(extracted, '2026-12-09T08:00:00.000Z');
    assertStrictContextRefV1(bundle.contextRef);

    expect(bundle.contextRef.eda).toBe('jlceda-pcb');
    expect(bundle.contextRef.editor).toBe('pcb');
    expect(bundle.contextRef.eda_version).toBe('4.1.126');
    expect(bundle.contextRef.label).toBe('JLCEDA PCB · MainBoard · USB_DP,USB_DM');
    expect(bundle.contextRef.bbox_uu).toEqual([0, 100, 1000, 200]);
    expect(bundle.contextRef.branch_items).toEqual([]);
    expect(bundle.contextRef.selection).toHaveLength(1);
    expect(bundle.contextRef.summary).toContain('[JLCEDA:PCB | MainBoard | USB_DP,USB_DM]');
    expect(bundle.contextRef.summary).toContain('DiffPair USB');
    expect(bundle.contextRef.summary).toContain('ΔL=0.18mm');
    expect(bundle.estimatedTokens).toBeLessThan(350);
    expect(estimateTokens(bundle.standaloneText)).toBeLessThan(350);

    // Deterministic ID & fingerprint
    const bundle2 = formatContextBundle(extracted, '2026-12-09T09:00:00.000Z');
    expect(bundle2.contextRef.id).toBe(bundle.contextRef.id);
    expect(bundle2.fingerprint).toBe(bundle.fingerprint);

    // Codex resourceMention HTML helper (matches eda-bridge-runtime/clipboard.py spec)
    expect(bundle.codexMentionHtml).toContain(
      `resource-mention-resource-uri="${bundle.contextRef.uri}"`,
    );
    expect(bundle.codexMentionHtml).toContain('resource-mention-server="eda-bridge-runtime"');
    expect(bundle.codexMentionHtml).toContain(
      `resource-mention-title="${bundle.contextRef.label}"`,
    );
    expect(bundle.codexMentionHtml).toContain(bundle.contextRef.markdown);
  });

  it('strictly clamps verbose multi-component selections below 350 tokens', () => {
    const hugeComponents = Array.from({ length: 12 }, (_, idx) => ({
      primitiveId: `c_${idx}`,
      designator: `U${idx + 1}`,
      name: `LONG_PART_NUMBER_CONTROLLER_${idx}_INDUSTRIAL_GRADE`,
      manufacturerId: `MPN-LONG-SERIES-${idx}-REV2`,
      supplierId: `C${100000 + idx}`,
      footprint: 'LQFP-64_10x10mm_P0.5mm',
      x: idx * 100,
      y: 200,
      pins: Array.from({ length: 20 }, (__, p) => ({
        pinNumber: String(p + 1),
        pinName: `GPIO_PORT_PIN_${p + 1}`,
        net: `SIGNAL_NET_BUS_${idx}_${p + 1}`,
      })),
    }));

    const extracted: ExtractedContext = {
      scope: 'selection',
      target: {
        project_name: 'LargeBoard',
        document_name: 'MainSheet',
        document_type: 'schematic(1)',
        editor_domain: 'sch',
        eda_version: '4.1.126',
      },
      selection: {
        kind: 'sch_selection',
        count: hugeComponents.length,
        primitive_ids: hugeComponents.map((c) => c.primitiveId),
        designators: hugeComponents.map((c) => c.designator),
        nets: Array.from({ length: 25 }, (_, i) => `SIGNAL_NET_BUS_${i}`),
        items_summary: '12 comp',
      },
      sch: {
        kind: 'sch_selection',
        components: hugeComponents,
        wires: [],
        nets: Array.from({ length: 25 }, (_, i) => `SIGNAL_NET_BUS_${i}`),
        neighbors: Array.from({ length: 12 }, (_, i) => ({
          designator: `R${i + 1}`,
          name: '10k 0402 1%',
          sharedNets: [`SIGNAL_NET_BUS_${i}`],
          pinConnections: [`R${i + 1}.1`],
        })),
        symbolPins: [],
        drcErrors: Array.from({ length: 5 }, (_, i) => ({
          type: 'error',
          rule: `RuleViolation_${i}`,
          net: `SIGNAL_NET_BUS_${i}`,
          primitives: [`U${i + 1}`],
        })),
      },
      warnings: [],
    };

    const bundle = formatContextBundle(extracted);
    assertStrictContextRefV1(bundle.contextRef);
    expect(bundle.estimatedTokens).toBeLessThan(350);
    expect(estimateTokens(bundle.contextRef.summary)).toBeLessThan(350);
  });
});
