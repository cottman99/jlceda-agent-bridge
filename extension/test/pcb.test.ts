import { describe, expect, it } from 'vitest';
import { extractPcbContext } from '../src/extractors/pcb';
import { createMockEda } from './mock_eda';

function makePcbTrack(cfg: {
  id: string;
  net: string;
  layer: number;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  widthMil: number;
  entireTrack?: any[];
}) {
  return {
    getState_PrimitiveType: () => 'Line',
    getState_PrimitiveId: () => cfg.id,
    getState_Net: () => cfg.net,
    getState_Layer: () => cfg.layer,
    getState_StartX: () => cfg.sx,
    getState_StartY: () => cfg.sy,
    getState_EndX: () => cfg.ex,
    getState_EndY: () => cfg.ey,
    getState_LineWidth: () => cfg.widthMil,
    getEntireTrack: async () => cfg.entireTrack ?? [],
  };
}

function makePcbVia(id: string, net: string, x: number, y: number) {
  return {
    getState_PrimitiveType: () => 'Via',
    getState_PrimitiveId: () => id,
    getState_Net: () => net,
    getState_X: () => x,
    getState_Y: () => y,
    getState_Diameter: () => 24,
    getState_HoleDiameter: () => 12,
    getState_ViaType: () => 'Through',
  };
}

describe('PCB extractor', () => {
  it('matches the properties pane with a shifted origin and retains native bbox units', async () => {
    const { eda } = createMockEda({ documentType: 3 });
    const comp = {
      getState_PrimitiveType: () => 'Component',
      getState_PrimitiveId: () => 'u20',
      getState_Designator: () => 'U20',
      getState_X: () => 646.0316,
      getState_Y: () => 2436.246,
    };
    eda.pcb_Document = { getCanvasOrigin: async () => ({ offsetX: 0.0031, offsetY: 3543.2821 }) } as any;
    eda.pcb_SelectControl = {
      getAllSelectedPrimitives: async () => [comp, makePcbVia('v', 'SD', 646.0316, 2436.246)],
    } as any;
    const { pcb } = await extractPcbContext(eda, { documentType: 'pcb(3)', isFootprintEditor: false });
    expect(pcb?.positionFrame).toBe('canvas');
    expect(pcb?.components[0]).toMatchObject({ xMm: 16.409, yMm: -28.119 });
    expect(pcb?.vias[0]).toMatchObject({ xMm: 16.409, yMm: -28.119 });
    expect(pcb?.bboxFrame).toBe('data');
    expect(pcb?.bbox).toMatchObject({ min_x: 646.0316, min_y: 2436.246, unit: 'mil' });
  });

  it('extracts track getEntireTrack length/vias, diff-pair ΔL, equal-length group, stackup, and nearby DRC', async () => {
    const { eda } = createMockEda({ documentType: 3, pcbName: 'MainBoard' });

    const seg2 = makePcbTrack({
      id: 'tr_2',
      net: 'USB_DP',
      layer: 1,
      sx: 500,
      sy: 100,
      ex: 1000,
      ey: 100,
      widthMil: 6,
    });
    const via1 = makePcbVia('via_1', 'USB_DP', 500, 100);
    const seg1 = makePcbTrack({
      id: 'tr_1',
      net: 'USB_DP',
      layer: 1,
      sx: 0,
      sy: 100,
      ex: 500,
      ey: 100,
      widthMil: 6,
      entireTrack: [
        makePcbTrack({ id: 'tr_1', net: 'USB_DP', layer: 1, sx: 0, sy: 100, ex: 500, ey: 100, widthMil: 6 }),
        via1,
        seg2,
      ],
    });

    eda.pcb_SelectControl = {
      getAllSelectedPrimitives: async () => [seg1],
      getAllSelectedPrimitives_PrimitiveId: async () => ['tr_1'],
    } as any;

    const netLengthsMil: Record<string, number> = {
      USB_DP: 1350.39, // ~34.30 mm
      USB_DM: 1343.31, // ~34.12 mm -> ΔL = 0.18 mm
      SPI_D0: 800,
      SPI_D1: 820,
    };

    eda.pcb_Net = {
      getNetLength: async (net: string) => netLengthsMil[net],
      getAllNetsName: async () => Object.keys(netLengthsMil),
    } as any;

    eda.pcb_Drc = {
      getAllDifferentialPairs: async () => [
        { name: 'USB_FS', positiveNet: 'USB_DP', negativeNet: 'USB_DM' },
      ],
      getAllEqualLengthNetGroups: async () => [
        { name: 'USB_EQ', nets: ['USB_DP', 'USB_DM'], color: null },
      ],
      getDrcResult: async () => ({
        state: 'failed',
        totalCount: 2,
        failedItems: 2,
        violations: [
          {
            ruleName: 'Clearance',
            errorType: 'TrackToPad',
            layerIds: [1],
            position: { x: 250, y: 110 },
            obj1: 'tr_1',
            obj1Type: 'Line',
            obj2: 'pad_9',
            obj2Type: 'Pad',
            explanation: 'USB_DP clearance 0.11mm < 0.15mm',
            globalIndex: '1',
          },
          {
            ruleName: 'SilkToSolder',
            errorType: 'Silkscreen',
            layerIds: [3],
            position: { x: 9000, y: 9000 },
            obj1: 'silk_99',
            obj1Type: 'String',
            explanation: 'Far away silkscreen warning',
            globalIndex: '2',
          },
        ],
      }),
    } as any;

    eda.pcb_Layer = {
      getAllLayers: async () => [
        { id: 1, name: 'TopLayer' },
        { id: 15, name: 'Inner1' },
        { id: 16, name: 'Inner2' },
        { id: 2, name: 'BottomLayer' },
      ],
      getCurrentPhysicalStackingConfigurationName: async () => 'JLC04161H-3313',
      getStackup: async () => ({
        totalThickness: 1.6,
        unit: 'mm',
        layers: [
          { layerId: 1, layerName: 'TopLayer', kind: 'copper', zIndex: 1 },
          { layerId: 15, layerName: 'Inner1', kind: 'copper', zIndex: 2 },
          { layerId: 16, layerName: 'Inner2', kind: 'copper', zIndex: 3 },
          { layerId: 2, layerName: 'BottomLayer', kind: 'copper', zIndex: 4 },
        ],
      }),
    } as any;

    const extracted = await extractPcbContext(
      eda,
      {
        uuid: 'pcb-1',
        name: 'MainBoard',
        documentType: 'pcb(3)',
        isFootprintEditor: false,
      },
      { includeDrc: true },
    );

    expect(extracted.scope).toBe('selection');
    expect(extracted.pcb?.tracks).toHaveLength(1);
    const track = extracted.pcb!.tracks[0];
    expect(track.net).toBe('USB_DP');
    expect(track.entireTrackVias).toBe(1);
    expect(track.entireTrackLengthMm).toBeCloseTo(25.4, 1);
    expect(track.netTotalLengthMm).toBeCloseTo(34.3, 1);

    // Diff pair partner net & ΔL
    expect(extracted.pcb?.diffPairs).toHaveLength(1);
    expect(extracted.pcb?.diffPairs[0].negativeNet).toBe('USB_DM');
    expect(extracted.pcb?.diffPairs[0].deltaLengthMm).toBeCloseTo(0.18, 2);

    // Equal-length group
    expect(extracted.pcb?.equalLengthGroups).toHaveLength(1);
    expect(extracted.pcb?.equalLengthGroups[0].deltaLengthMm).toBeCloseTo(0.18, 2);

    // Stackup summary
    expect(extracted.pcb?.stackup?.configName).toBe('JLC04161H-3313');
    expect(extracted.pcb?.stackup?.copperLayers).toBe(4);
    expect(extracted.pcb?.stackup?.totalThicknessMm).toBe(1.6);

    // Nearby DRC filtered (excludes far-away silkscreen violation)
    expect(extracted.pcb?.drcViolations).toHaveLength(1);
    expect(extracted.pcb?.drcViolations[0].ruleName).toBe('Clearance');
  });

  it('extracts 3D bounding box for selected PCB component and board overview on empty selection', async () => {
    const { eda } = createMockEda({ documentType: 3, pcbName: 'SensorBoard' });
    const comp = {
      getState_PrimitiveType: () => 'Component',
      getState_PrimitiveId: () => 'pcb_u1',
      getState_Designator: () => 'U1',
      getState_Name: () => 'ESP32-S3-WROOM-1',
      getState_Footprint: () => ({ name: 'ESP32-S3-WROOM-1' }),
      getState_Layer: () => 1,
      getState_X: () => 1000,
      getState_Y: () => 1000,
      getState_Rotation: () => 90,
      getState_SupplierId: () => 'C2913202',
      getState_Pads: () => [
        { primitiveId: 'p1', padNumber: '1', net: 'GND' },
        { primitiveId: 'p2', padNumber: '2', net: '3V3' },
      ],
    };

    eda.pcb_SelectControl = { getAllSelectedPrimitives: async () => [comp] } as any;
    eda.pcb_PrimitiveComponent = {
      get3DModelBBoxes: async () => [
        {
          primitiveId: 'pcb_u1',
          model3D: { libraryUuid: 'l', uuid: 'm', name: 'esp32' },
          minX: 0,
          maxX: 708.66, // 18 mm
          minY: 0,
          maxY: 1003.94, // 25.5 mm
          minZ: 0,
          maxZ: 125.98, // 3.2 mm
        },
      ],
      getAllPrimitiveId: async () => ['pcb_u1', 'pcb_r1'],
    } as any;

    const extracted = await extractPcbContext(eda, {
      uuid: 'pcb-2',
      name: 'SensorBoard',
      documentType: 'pcb(3)',
      isFootprintEditor: false,
    });

    expect(extracted.pcb?.components[0].bbox3dMm).toEqual({ dx: 18, dy: 25.5, dz: 3.2 });
    expect(extracted.pcb?.positionFrame).toBe('data');
    expect(extracted.pcb?.components[0]).toMatchObject({ xMm: 25.4, yMm: 25.4 });

    // Empty selection -> Board overview
    eda.pcb_SelectControl = { getAllSelectedPrimitives: async () => [] } as any;
    eda.pcb_Net = { getAllNetsName: async () => ['GND', '3V3', 'TX', 'RX'] } as any;
    eda.pcb_Layer = { getTheNumberOfCopperLayers: async () => 4 } as any;
    eda.pcb_Drc = { getDrcResult: async () => ({ state: 'passed', totalCount: 0, failedItems: 0, violations: [] }) } as any;

    const overview = await extractPcbContext(eda, {
      uuid: 'pcb-2',
      name: 'SensorBoard',
      documentType: 'pcb(3)',
      isFootprintEditor: false,
    });
    expect(overview.scope).toBe('design');
    expect(overview.pcb?.overview).toEqual({
      copperLayers: 4,
      componentCount: 2,
      netCount: 4,
      drcState: 'passed',
      drcTotalCount: 0,
    });
  });

  it('extracts pad table with solder/paste mask expansion in Footprint Editor mode', async () => {
    const { eda } = createMockEda({ documentType: 4 });
    eda.pcb_SelectControl = { getAllSelectedPrimitives: async () => [] } as any;
    eda.pcb_PrimitivePad = {
      getAll: async () => [
        {
          getState_PrimitiveType: () => 'Pad',
          getState_PrimitiveId: () => 'fp_pad_1',
          getState_PadNumber: () => '1',
          getState_Layer: () => 1,
          getState_X: () => 0,
          getState_Y: () => 0,
          getState_Pad: () => ['RECT', 47.24, 23.62],
          getState_Hole: () => null,
          getState_SolderMaskAndPasteMaskExpansion: () => ({
            solderMaskExpansion: 2,
            pasteMaskExpansion: -1,
          }),
        },
      ],
    } as any;

    const extracted = await extractPcbContext(eda, {
      uuid: 'fp-1',
      name: 'QFN-24-EP',
      documentType: 'footprint(4)',
      isFootprintEditor: true,
    });

    expect(extracted.target.editor_domain).toBe('footprint');
    expect(extracted.pcb?.kind).toBe('footprint_editor');
    expect(extracted.pcb?.pads).toHaveLength(1);
    expect(extracted.pcb?.pads[0].shape).toContain('RECT(1.2x0.6mm)');
    expect(extracted.pcb?.pads[0].maskExpansion).toContain('SM:0.051mm/PM:-0.025mm');
  });
});
