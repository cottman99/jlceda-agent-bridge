import { describe, expect, it } from 'vitest';
import { extractSchematicContext } from '../src/extractors/schematic';
import { createMockEda } from './mock_eda';

function makeSchComp(cfg: {
  id: string;
  designator: string;
  name?: string;
  componentType?: string;
  manufacturer?: string;
  manufacturerId?: string;
  supplier?: string;
  supplierId?: string;
  footprint?: string;
  x?: number;
  y?: number;
  net?: string;
  otherProperty?: Record<string, string | number | boolean>;
}) {
  return {
    getState_PrimitiveType: () => 'Component',
    getState_PrimitiveId: () => cfg.id,
    getState_Designator: () => cfg.designator,
    getState_Name: () => cfg.name,
    getState_ComponentType: () => cfg.componentType ?? 'part',
    getState_Manufacturer: () => cfg.manufacturer,
    getState_ManufacturerId: () => cfg.manufacturerId,
    getState_Supplier: () => cfg.supplier,
    getState_SupplierId: () => cfg.supplierId,
    getState_Footprint: () => (cfg.footprint ? { libraryUuid: 'lib1', uuid: 'fp1', name: cfg.footprint } : undefined),
    getState_X: () => cfg.x ?? 100,
    getState_Y: () => cfg.y ?? 200,
    getState_Net: () => cfg.net,
    getState_OtherProperty: () => cfg.otherProperty,
  };
}

function makeSchPin(cfg: {
  id: string;
  num: string;
  name: string;
  x: number;
  y: number;
  net?: string;
  pinType?: string;
  noConnected?: boolean;
}) {
  return {
    getState_PrimitiveType: () => 'ComponentPin',
    getState_PrimitiveId: () => cfg.id,
    getState_PinNumber: () => cfg.num,
    getState_PinName: () => cfg.name,
    getState_X: () => cfg.x,
    getState_Y: () => cfg.y,
    getState_Net: cfg.net ? () => cfg.net : undefined,
    getState_pinType: () => cfg.pinType ?? 'Passive',
    getState_NoConnected: () => Boolean(cfg.noConnected),
    getState_OtherProperty: () => undefined,
  };
}

describe('Schematic extractor', () => {
  it('extracts selected component with LCSC C#, pins via wire matching, 1-hop neighbors, and ERC', async () => {
    const { eda } = createMockEda({ documentType: 1, sheetName: 'PowerBuck' });

    const u3 = makeSchComp({
      id: 'comp_u3',
      designator: 'U3',
      name: 'TPS54302DDCR',
      manufacturer: 'TI',
      manufacturerId: 'TPS54302DDCR',
      supplier: 'LCSC',
      supplierId: 'C155786',
      footprint: 'SOT-23-6',
      x: 500,
      y: 400,
      otherProperty: { Voltage: '28V', Current: '3A' },
    });
    const r12 = makeSchComp({
      id: 'comp_r12',
      designator: 'R12',
      name: '100k',
      supplierId: 'C25803',
      footprint: 'R0402',
      x: 700,
      y: 400,
    });
    const l1 = makeSchComp({
      id: 'comp_l1',
      designator: 'L1',
      name: '4.7uH',
      x: 720,
      y: 350,
    });

    const pinsByComp: Record<string, any[]> = {
      comp_u3: [
        makeSchPin({ id: 'p1', num: '1', name: 'GND', x: 480, y: 380, net: 'GND' }),
        // Pin 2 deliberately omits getState_Net to test coordinate-based wire resolution!
        makeSchPin({ id: 'p2', num: '2', name: 'SW', x: 520, y: 400 }),
        makeSchPin({ id: 'p3', num: '3', name: 'VIN', x: 480, y: 420, net: 'VBUS_24V' }),
        makeSchPin({ id: 'p4', num: '4', name: 'FB', x: 520, y: 420 }),
        makeSchPin({ id: 'p5', num: '5', name: 'EN', x: 480, y: 440, noConnected: true }),
      ],
      comp_r12: [
        makeSchPin({ id: 'rp1', num: '1', name: '1', x: 680, y: 420 }),
        makeSchPin({ id: 'rp2', num: '2', name: '2', x: 720, y: 420, net: 'GND' }),
      ],
      comp_l1: [
        makeSchPin({ id: 'lp1', num: '1', name: '1', x: 620, y: 400 }),
        makeSchPin({ id: 'lp2', num: '2', name: '2', x: 740, y: 400, net: '3V3' }),
      ],
    };

    eda.sch_SelectControl = {
      getAllSelectedPrimitives: async () => [u3],
      getAllSelectedPrimitives_PrimitiveId: async () => ['comp_u3'],
    } as any;

    eda.sch_PrimitiveComponent = {
      getAll: async () => [u3, r12, l1],
      getAllPinsByPrimitiveId: async (id: string) => pinsByComp[id] ?? [],
    } as any;

    eda.sch_PrimitiveWire = {
      getAll: async () => [
        {
          getState_PrimitiveType: () => 'Wire',
          getState_PrimitiveId: () => 'w_sw',
          getState_Net: () => 'BUCK_SW',
          getState_Line: () => [520, 400, 620, 400],
        },
        {
          getState_PrimitiveType: () => 'Wire',
          getState_PrimitiveId: () => 'w_fb',
          getState_Net: () => 'BUCK_FB',
          getState_Line: () => [520, 420, 680, 420],
        },
      ],
    } as any;

    eda.sch_Drc = {
      check: async () => [
        {
          type: 'warn',
          rule: 'Unconnected Pin',
          net: 'BUCK_FB',
          primitives: [{ designator: 'U3', primitiveId: 'comp_u3' }],
        },
        {
          type: 'error',
          rule: 'Unrelated Sheet Error',
          net: 'OTHER_NET',
          primitives: [{ designator: 'U99', primitiveId: 'comp_u99' }],
        },
      ],
    } as any;

    const extracted = await extractSchematicContext(
      eda,
      {
        uuid: 'sheet-1',
        name: 'PowerBuck',
        documentType: 'schematic(1)',
        projectName: 'MotorCtrl',
        isSymbolEditor: false,
      },
      { includeDrc: true },
    );

    expect(extracted.scope).toBe('selection');
    expect(extracted.sch?.kind).toBe('sch_selection');
    expect(extracted.sch?.components).toHaveLength(1);
    expect(extracted.sch?.components[0].supplierId).toBe('C155786');
    expect(extracted.sch?.components[0].footprint).toBe('SOT-23-6');

    const swPin = extracted.sch?.components[0].pins.find((p) => p.pinNumber === '2');
    const fbPin = extracted.sch?.components[0].pins.find((p) => p.pinNumber === '4');
    expect(swPin?.net).toBe('BUCK_SW');
    expect(fbPin?.net).toBe('BUCK_FB');

    // 1-hop neighbors discovered via shared signal nets BUCK_SW & BUCK_FB
    const neighborDesignators = extracted.sch?.neighbors.map((n) => n.designator).sort();
    expect(neighborDesignators).toEqual(['L1', 'R12']);

    // ERC filtered to only U3 / selected nets
    expect(extracted.sch?.drcErrors).toHaveLength(1);
    expect(extracted.sch?.drcErrors[0].rule).toBe('Unconnected Pin');
  });

  it('produces sheet overview with IC list and power nets when selection is empty', async () => {
    const { eda } = createMockEda({ documentType: 1, sheetName: 'TopSheet' });
    eda.sch_SelectControl = {
      getAllSelectedPrimitives: async () => [],
      getAllSelectedPrimitives_PrimitiveId: async () => [],
    } as any;
    eda.sch_PrimitiveComponent = {
      getAll: async () => [
        makeSchComp({ id: 'c1', designator: 'U1', name: 'STM32G431CBU6', supplierId: 'C529335' }),
        makeSchComp({ id: 'c2', designator: 'U2', name: 'TPS54302', supplierId: 'C155786' }),
        makeSchComp({ id: 'c3', designator: 'R1', name: '10k' }),
      ],
    } as any;
    eda.sch_Net = {
      getAllNetsName: async () => ['GND', '3V3', 'VBUS', 'SPI_SCK', 'SPI_MOSI'],
    } as any;
    eda.sch_PrimitiveWire = { getAll: async () => [] } as any;

    const extracted = await extractSchematicContext(eda, {
      uuid: 'sheet-top',
      name: 'TopSheet',
      documentType: 'schematic(1)',
      isSymbolEditor: false,
    });

    expect(extracted.scope).toBe('design');
    expect(extracted.sch?.kind).toBe('sch_overview');
    expect(extracted.sch?.overview?.totalComponents).toBe(3);
    expect(extracted.sch?.overview?.totalNets).toBe(5);
    expect(extracted.sch?.overview?.icList.map((c) => c.designator)).toEqual(['U1', 'U2']);
    expect(extracted.sch?.overview?.powerNets).toEqual(['3V3', 'GND', 'VBUS']);
  });

  it('extracts symbol pins in Symbol Editor mode', async () => {
    const { eda } = createMockEda({ documentType: 2 });
    eda.sch_SelectControl = { getAllSelectedPrimitives: async () => [] } as any;
    eda.sch_PrimitivePin = {
      getAll: async () => [
        makeSchPin({ id: 'sp1', num: '1', name: 'VCC', x: 0, y: 100, pinType: 'Power' }),
        makeSchPin({ id: 'sp2', num: '2', name: 'SDA', x: 0, y: 80, pinType: 'Bidirectional' }),
      ],
    } as any;

    const extracted = await extractSchematicContext(eda, {
      uuid: 'sym-1',
      name: 'BME280',
      documentType: 'symbol(2)',
      isSymbolEditor: true,
    });

    expect(extracted.target.editor_domain).toBe('symbol');
    expect(extracted.sch?.kind).toBe('symbol_editor');
    expect(extracted.sch?.symbolPins).toHaveLength(2);
    expect(extracted.sch?.symbolPins[1].pinName).toBe('SDA');
  });
});
