function createCatalog({ rpc }) {
  let modelCatalogPromise;
  let modelCatalogUpdatedAt = 0;
  let rateLimitsCache = null;
  let rateLimitsCacheAt = 0;
  let rateLimitsRequest = null;

  async function getModels() {
    if (modelCatalogUpdatedAt && Date.now() - modelCatalogUpdatedAt > 60_000) modelCatalogPromise = null;
    if (!modelCatalogPromise) {
      modelCatalogUpdatedAt = 0;
      modelCatalogPromise = (async () => {
        const models = [];
        let cursor;
        do {
          const page = await rpc('model/list', { includeHidden: false, limit: 100, cursor });
          models.push(...(page.data || []));
          cursor = page.nextCursor || null;
        } while (cursor);
        modelCatalogUpdatedAt = Date.now();
        return models.map((model) => ({
          id: model.id,
          model: model.model,
          displayName: model.displayName,
          isDefault: model.isDefault,
          defaultReasoningEffort: model.defaultReasoningEffort,
          supportedReasoningEfforts: model.supportedReasoningEfforts || [],
        }));
      })().catch((error) => {
        modelCatalogPromise = null;
        throw error;
      });
    }
    return modelCatalogPromise;
  }

  async function getRateLimits(forceRefresh = false) {
    const cacheTtlMs = 45_000;
    if (!forceRefresh && rateLimitsCache && Date.now() - rateLimitsCacheAt < cacheTtlMs)
      return { rateLimits: rateLimitsCache, fetchedAt: rateLimitsCacheAt };
    if (rateLimitsRequest) return rateLimitsRequest;
    rateLimitsRequest = rpc('account/rateLimits/read', { excludeResetCreditDetails: true }, 12000)
      .then((result) => {
        if (!result || !result.rateLimits) throw new Error('额度信息暂不可用');
        rateLimitsCache = result;
        rateLimitsCacheAt = Date.now();
        return { rateLimits: result, fetchedAt: rateLimitsCacheAt };
      })
      .finally(() => {
        rateLimitsRequest = null;
      });
    return rateLimitsRequest;
  }

  return {
    getModels,
    getRateLimits,
    reset() {
      modelCatalogPromise = null;
      rateLimitsCache = null;
      rateLimitsRequest = null;
    },
  };
}
export { createCatalog };
