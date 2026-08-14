import { describe, expect, it } from 'vitest';

import { getUpdateInstallBlockReason } from './UpdateSafety.js';

describe('application update installation guard', () => {
  it('allows a downloaded update when no operation is active', () => {
    expect(getUpdateInstallBlockReason('downloaded', false)).toBeNull();
  });

  it('blocks installation during a USB or image operation', () => {
    expect(getUpdateInstallBlockReason('downloaded', true)).toContain('active USB or image operation');
  });

  it('blocks installation before an update is downloaded', () => {
    expect(getUpdateInstallBlockReason('available', false)).toContain('Download an update');
  });
});
