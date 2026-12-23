import { describe, expect, it } from 'vitest';

import {
  clipLicenseCustomerName,
  formatLicensedToolbarHint,
  formatLicensedToolbarTitle,
  LICENSE_TOOLBAR_CUSTOMER_NAME_MAX,
} from './licenseToolbarHint';

describe('licenseToolbarHint', () => {
  it('keeps names within 5 characters unchanged', () => {
    expect(LICENSE_TOOLBAR_CUSTOMER_NAME_MAX).toBe(5);
    expect(clipLicenseCustomerName('张三')).toBe('张三');
    expect(clipLicenseCustomerName('某某科技')).toBe('某某科技');
    expect(clipLicenseCustomerName('Lemon')).toBe('Lemon');
  });

  it('clips names longer than 5 characters for the toolbar', () => {
    expect(clipLicenseCustomerName('某某科技有限公司')).toBe('某某科技有');
    expect(clipLicenseCustomerName('LemonDB')).toBe('Lemon');
    expect(formatLicensedToolbarHint('某某科技有限公司')).toBe('已授权：某某科技有');
  });

  it('keeps the full customer name in the hover title', () => {
    expect(formatLicensedToolbarTitle('某某科技有限公司')).toBe(
      '已授权：某某科技有限公司',
    );
    expect(formatLicensedToolbarHint('')).toBe('已授权');
    expect(formatLicensedToolbarTitle('  ')).toBe('已授权');
  });
});
