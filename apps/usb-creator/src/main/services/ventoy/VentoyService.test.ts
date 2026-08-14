import { describe, expect, it } from 'vitest';

import { getVentoyCategory, getVentoyDiskNumber } from './VentoyService.js';

describe('Ventoy safety helpers', () => {
  it('accepts only Windows physical USB disk identifiers', () => {
    expect(getVentoyDiskNumber('windows-usb-disk-12')).toBe('12');
    expect(() => getVentoyDiskNumber('windows-usb-volume-E:')).toThrow(/physical disk/);
    expect(() => getVentoyDiskNumber('windows-usb-disk--1')).toThrow(/physical disk/);
  });

  it('assigns useful catalog categories without affecting boot behavior', () => {
    expect(getVentoyCategory('ubuntu-24.04.3-desktop-amd64.iso')).toBe('Linux');
    expect(getVentoyCategory('kali-linux-2026.iso')).toBe('Security');
    expect(getVentoyCategory('Windows_11_24H2.iso')).toBe('Windows');
    expect(getVentoyCategory('clonezilla-live.iso')).toBe('Recovery');
    expect(getVentoyCategory('custom-lab.iso')).toBe('Other');
  });
});
