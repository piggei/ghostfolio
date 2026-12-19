import { ConfigurationService } from './configuration.service';

describe('ConfigurationService', () => {
  const originalAccessTokenSalt = process.env.ACCESS_TOKEN_SALT;
  const originalJwtSecretKey = process.env.JWT_SECRET_KEY;
  const originalGhostfolioNg = process.env.GHOSTFOLIO_NG;
  const originalSplitCoordination =
    process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION;

  afterEach(() => {
    if (originalAccessTokenSalt === undefined) {
      delete process.env.ACCESS_TOKEN_SALT;
    } else {
      process.env.ACCESS_TOKEN_SALT = originalAccessTokenSalt;
    }

    if (originalJwtSecretKey === undefined) {
      delete process.env.JWT_SECRET_KEY;
    } else {
      process.env.JWT_SECRET_KEY = originalJwtSecretKey;
    }

    if (originalSplitCoordination === undefined) {
      delete process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION;
    } else {
      process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION =
        originalSplitCoordination;
    }

    if (originalGhostfolioNg === undefined) {
      delete process.env.GHOSTFOLIO_NG;
    } else {
      process.env.GHOSTFOLIO_NG = originalGhostfolioNg;
    }
  });

  beforeEach(() => {
    process.env.ACCESS_TOKEN_SALT = 'test-access-token-salt';
    process.env.JWT_SECRET_KEY = 'test-jwt-secret-key';
    delete process.env.GHOSTFOLIO_NG;
    delete process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION;
  });

  it('should disable Ghostfolio NG by default', () => {
    const configurationService = new ConfigurationService();

    expect(configurationService.get('GHOSTFOLIO_NG')).toBe(false);
  });

  it('keeps split coordination opt-in and accepts explicit activation', () => {
    expect(
      new ConfigurationService().get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      )
    ).toBe(false);
    process.env.ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION = 'true';
    expect(
      new ConfigurationService().get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      )
    ).toBe(true);
  });

  it('keeps the portfolio response revision guard opt-in', () => {
    const previous =
      process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD;
    try {
      delete process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD;
      expect(
        new ConfigurationService().get(
          'ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD'
        )
      ).toBe(false);
      process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD = 'true';
      expect(
        new ConfigurationService().get(
          'ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD'
        )
      ).toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD;
      } else {
        process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD = previous;
      }
    }
  });

  it('keeps the portfolio response FX context opt-in', () => {
    const previous = process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT;
    try {
      delete process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT;
      expect(
        new ConfigurationService().get(
          'ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT'
        )
      ).toBe(false);
      process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT = 'true';
      expect(
        new ConfigurationService().get(
          'ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT'
        )
      ).toBe(true);
    } finally {
      if (previous === undefined) {
        delete process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT;
      } else {
        process.env.ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT = previous;
      }
    }
  });

  it('should enable Ghostfolio NG when explicitly configured', () => {
    process.env.GHOSTFOLIO_NG = 'true';

    const configurationService = new ConfigurationService();

    expect(configurationService.get('GHOSTFOLIO_NG')).toBe(true);
  });
});
