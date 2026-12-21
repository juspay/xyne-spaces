import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isGeneratedInitialsPicture } from '@/src/features/conversation/model/person-face';
import { initialsOf } from '@/src/ui/avatar/avatar.initials';

describe('isGeneratedInitialsPicture', () => {
  it('spots pictures that only draw initials', () => {
    assert.equal(isGeneratedInitialsPicture('https://ui-avatars.com/api/?name=Arjun%20Rao'), true);
    assert.equal(isGeneratedInitialsPicture('https://cdn.ui-avatars.com/api/x'), true);
  });

  it('keeps real photos and empty values', () => {
    assert.equal(isGeneratedInitialsPicture('https://lh3.googleusercontent.com/a/photo'), false);
    assert.equal(isGeneratedInitialsPicture('https://evil.com/?u=ui-avatars.com'), false);
    assert.equal(isGeneratedInitialsPicture(null), false);
    assert.equal(isGeneratedInitialsPicture(undefined), false);
  });
});

describe('initialsOf', () => {
  it('takes the first letters of the first two words', () => {
    assert.equal(initialsOf('Ravi Shah'), 'RS');
    assert.equal(initialsOf('ravi kumar shah'), 'RK');
  });

  it('handles one word and blank names', () => {
    assert.equal(initialsOf('Ravi'), 'R');
    assert.equal(initialsOf('   '), '?');
  });
});
