import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// claw-auth posts these results signed with its service assertion and holds no x-s2s-key:
// behind the s2sKey check (`options`) every result answers 401 and is dropped (auto-draft never
// saved, desk report and desk canvas stuck as "generating"). They must use `clawOptions`.
// Read from source: the route module's import graph (Zero's ESM client) does not load under jest.
const source = readFileSync(join(__dirname, 's2s.controller.ts'), 'utf8');

describe('Claw result callbacks', () => {
  it.each(['internalAutodraftCallback', 'internalDeskReportCallback', 'internalDeskCanvasCallback'])(
    '%s takes claw-auth’s signed assertion (clawOptions), not x-s2s-key',
    (name) => {
      const declaration = source.match(new RegExp(`export const ${name} = controller\\(api\\.internal\\.\\w+, (\\w+),`));
      expect(declaration?.[1]).toBe('clawOptions');
    },
  );
});
