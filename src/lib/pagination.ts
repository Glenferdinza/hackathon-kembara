export function parsePaginationParams(
  searchParams: URLSearchParams,
  defaultLimit = 10,
  maxLimit = 200
) {
  const rawPage = parseInt(searchParams.get('page') || '1', 10);
  const rawLimit = parseInt(searchParams.get('limit') || String(defaultLimit), 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(maxLimit, rawLimit)
      : defaultLimit;
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}
