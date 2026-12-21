// Resolve at read time, so a cached library cannot grant an extra day of use.
// Only an explicit date is a limit. Original publication dates are provenance.
export function validityOf(labels: readonly string[], validUntil?: unknown) {
  const tags = labels.map(t => t.normalize("NFKC").trim());
  if (tags.some(t => /^(?:已(?:废止|替代|停用|撤销|过期|失效|作废)|停用|作废|deprecated|expired|revoked)(?:$|[ :·])/i.test(t))) {
    return { excluded:true, validity:"已停用" };
  }
  const limits = tags.filter(t => /^有效至\s*:/.test(t)).map(t => t.slice(t.indexOf(":")+1).trim());
  if (validUntil !== undefined) limits.push(typeof validUntil === "string" ? validUntil.trim() : "");
  if (!limits.length) return {};
  const now = Date.now();
  for (const limit of limits) {
    const day = new Date(limit+"T23:59:59.999");
    // The Date parser accepts impossible dates like 2027-02-30 by rolling over.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(limit) || !(day.getTime() >= now) || day.getDate() !== Number(limit.slice(-2))) {
      return { excluded:true, validity:"有效期已过或无效" };
    }
  }
  return { validity:"有效至 "+limits.sort()[0] };
}
