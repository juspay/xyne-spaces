import { describe, expect, it } from 'vitest';
import { environmentFilesIn } from '../sandboxEnvironmentRequestsService';

const file = (name: string, text: string): File => new File([text], name);
const labelled = (environment: string): string =>
  `kind: Service\nmetadata:\n  labels:\n    xyne.ai/generated-environment: ${environment}\n`;

const APPROVED = [
  'acme-web/apply-notes.md',
  'acme-web/k8s/bake/sandboxes/Job.acme-web-golden-builder.yaml',
  'acme-web/k8s/golden/sandboxes/ConfigMap.prebake-acme-web.yaml',
];

describe('the files of one environment in a folder of the deploy repo', () => {
  const namesIn = async (files: File[]): Promise<string[]> =>
    (await environmentFilesIn(files, 'acme-web', APPROVED)).map(entry => entry.name);

  it('takes the approved files by name, also when somebody changed what is in them', async () => {
    expect(
      await namesIn([
        file('Job.acme-web-golden-builder.yaml', 'kind: Job\n'),
        file('Job.other-golden-builder.yaml', labelled('other')),
        file('apply-notes.md', 'notes'),
        file('stack.yaml', 'project_id: x\n'),
      ]),
    ).toEqual(['Job.acme-web-golden-builder.yaml']);
  });

  it('takes a file that was added to the environment, and none of an environment with a longer name', async () => {
    expect(
      await namesIn([
        file('Service.extra.yaml', labelled('acme-web')),
        file('Service.quoted.yaml', labelled('"acme-web"')),
        file('Service.longer.yaml', labelled('acme-web-2')),
        file('Service.prefixed.yaml', labelled('my-acme-web')),
      ]),
    ).toEqual(['Service.extra.yaml', 'Service.quoted.yaml']);
  });

  it('finds nothing in a folder that holds none of them', async () => {
    expect(await namesIn([file('README.md', labelled('acme-web'))])).toEqual([]);
  });
});
