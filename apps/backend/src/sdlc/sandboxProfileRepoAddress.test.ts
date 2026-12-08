// @xyne/shared ships as ESM dist/, which this CJS jest setup cannot load, so it is mocked
// (as sdlcMembershipRows.test.ts does). The address readers only take the GitHub host name from it.
jest.mock('@xyne/shared', () => ({ SDLC_GITHUB_HOST: 'github.com' }));

import { profileRepoAddress } from './sandboxProfileRepoAddress';
import { BitbucketServerVcsAdapter } from './vcs/BitbucketServerVcsAdapter';
import { GitHubVcsAdapter } from './vcs/GitHubVcsAdapter';

// the real readers Spaces registers a repository with
const github = new GitHubVcsAdapter();
const bitbucket = new BitbucketServerVcsAdapter('bitbucket.example.net');
const parse = (url: string) =>
  url.includes('github.com') ? github.parseRepositoryUrl(url) : bitbucket.parseRepositoryUrl(url);
const address = (url: string, canonicalUrl: string | null = null) => profileRepoAddress({ url, canonicalUrl }, parse);

describe('profileRepoAddress: the address a new sandbox profile gets for its repository', () => {
  it('keeps a clone address exactly as it was registered', () => {
    for (const url of [
      'ssh://git@ssh.bitbucket.example.net/proj/service.git',
      'git@github.com:example-org/app.git',
      'https://github.com/example-org/app.git',
      'https://github.com/Example-Org/App',
      'https://bitbucket.example.net/scm/PROJ/service.git',
    ]) {
      expect(address(url)).toBe(url);
    }
  });

  it('gives a repository registered by its browse link the clone address of that repository', () => {
    expect(address('https://bitbucket.example.net/projects/PROJ/repos/service/browse')).toBe(
      'https://bitbucket.example.net/scm/proj/service.git'
    );
    expect(address('https://bitbucket.example.net/projects/PROJ/repos/service')).toBe(
      'https://bitbucket.example.net/scm/proj/service.git'
    );
  });

  it('does not carry a query from the registered text into the profile', () => {
    expect(address('https://bitbucket.example.net/scm/proj/service.git?at=main')).toBe(
      'https://bitbucket.example.net/scm/proj/service.git'
    );
  });

  it('text the readers refuse (a login, a fragment) cannot be registered; if it is there anyway it is kept, and claw-auth refuses it', () => {
    for (const url of [
      'https://bot:TOKEN@bitbucket.example.net/scm/proj/service.git',
      'https://bot:TOKEN@github.com/example-org/app.git',
      'https://bitbucket.example.net/projects/PROJ/repos/service/browse?at=main#L1',
    ]) {
      expect(() => parse(url)).toThrow();
      expect(address(url)).toBe(url);
    }
  });

  it('uses the stored canonical address when there is one', () => {
    expect(
      address(
        'https://bitbucket.example.net/projects/PROJ/repos/service/browse',
        'https://bitbucket.example.net/scm/proj/service'
      )
    ).toBe('https://bitbucket.example.net/scm/proj/service.git');
  });

  it('a link with ".." in it becomes the clone address of the repository Spaces registered, not of the one written first', () => {
    // Spaces registers my-org/my-repo for this text; the profile now gets that repository's address
    expect(address('https://github.com/other-org/secret/tree/../../../my-org/my-repo')).toBe(
      'https://github.com/my-org/my-repo.git'
    );
  });

  it('keeps the registered text when it cannot be read, and leaves the decision to claw-auth', () => {
    expect(profileRepoAddress({ url: 'https://git.example.org/a/b', canonicalUrl: null }, () => { throw new Error('unknown host'); })).toBe(
      'https://git.example.org/a/b'
    );
  });
});
