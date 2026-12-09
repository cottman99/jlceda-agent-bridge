import { describe, expect, it } from 'vitest';
import { extractLibraryContext } from '../src/extractors/library';
import { createMockEda } from './mock_eda';

describe('Library extractor', () => {
  it('extracts bottom-panel LCSC Device with MPN, C#, footprint, JLC category, and specs', async () => {
    const { eda } = createMockEda();
    eda.lib_SelectControl = {
      getSelectedLibraryRowInfo: async () => ({
        uuid: 'dev-uuid-155786',
        libraryType: '3',
        libraryUuid: 'sys-lcsc-lib',
      }),
    } as any;
    eda.lib_Device = {
      get: async () => ({
        libraryType: '3',
        uuid: 'dev-uuid-155786',
        libraryUuid: 'sys-lcsc-lib',
        name: 'TPS54302DDCR',
        description: '4.5V to 28V Input, 3A Output, EMI Friendly Synchronous Step-Down Converter',
        association: {
          symbol: { name: 'TPS54302DDCR' },
          footprint: { name: 'SOT-23-6_L2.9-W1.6-P0.95-LS2.8-BR' },
        },
        property: {
          manufacturer: 'Texas Instruments',
          manufacturerId: 'TPS54302DDCR',
          supplier: 'LCSC',
          supplierId: 'C155786',
          otherProperty: {
            'JLCPCB Part Class': 'Basic Part',
            'Standard/Extend': 'standard',
            Package: 'SOT-23-6',
            Voltage: '4.5V~28V',
            Current: '3A',
          },
        },
        subPartNames: [],
      }),
    } as any;

    const extracted = await extractLibraryContext(eda, {
      projectUuid: 'proj-1',
      projectName: 'PowerBoard',
    });

    expect(extracted).toBeDefined();
    expect(extracted!.target.editor_domain).toBe('library');
    expect(extracted!.library?.libraryType).toBe('device');
    expect(extracted!.library?.supplierId).toBe('C155786');
    expect(extracted!.library?.manufacturerId).toBe('TPS54302DDCR');
    expect(extracted!.library?.footprintName).toBe('SOT-23-6_L2.9-W1.6-P0.95-LS2.8-BR');
    expect(extracted!.library?.properties.Current).toBe('3A');
  });

  it('extracts Symbol and Footprint library items cleanly', async () => {
    const { eda } = createMockEda();
    eda.lib_SelectControl = {
      getSelectedLibraryRowInfo: async () => ({
        uuid: 'fp-uuid-01',
        libraryType: '4',
        libraryUuid: 'personal-lib',
      }),
    } as any;
    eda.lib_Footprint = {
      get: async () => ({
        libraryType: '4',
        uuid: 'fp-uuid-01',
        libraryUuid: 'personal-lib',
        name: 'USB-C-16P-SMD',
        description: '16-pin USB Type-C receptacle footprint',
        otherProperty: { Package: 'SMD-16P' },
      }),
    } as any;

    const extracted = await extractLibraryContext(eda);
    expect(extracted?.library?.libraryType).toBe('footprint');
    expect(extracted?.library?.name).toBe('USB-C-16P-SMD');
  });
});
