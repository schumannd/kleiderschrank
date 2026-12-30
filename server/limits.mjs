// Anyone can use the app, so anonymous use is bounded per address and in total. Counters reset daily.
export const LIMITS = {
  itemsPerWardrobe: 300,
  minFreeBytes: 5e9,
  photos: { address: 200, total: 600 },
  wardrobes: { address: 10, total: 100 },
  suggestions: { address: 40, total: 150 },
  ai: { total: 400 }
};

export function openBudget(limits = LIMITS) {
  let day = '', used = new Map();
  return (kind, address) => {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== day) { day = today; used = new Map(); }
    const checks = [[kind, limits[kind].total]];
    if (address && limits[kind].address) checks.push([`${kind} ${address}`, limits[kind].address]);
    if (checks.some(([key, max]) => (used.get(key) ?? 0) >= max)) return false;
    for (const [key] of checks) used.set(key, (used.get(key) ?? 0) + 1);
    return true;
  };
}

// Round-robin over wardrobes, so one person's bulk upload does not make everyone else wait.
export function fairQueue(concurrency) {
  const waiting = new Map();
  let running = 0;
  const next = () => {
    while (running < concurrency && waiting.size) {
      const [key, jobs] = waiting.entries().next().value;
      waiting.delete(key);
      const job = jobs.shift();
      if (jobs.length) waiting.set(key, jobs);
      running++;
      Promise.resolve().then(job).catch(e => console.error(`wardrobe: ${e.message}`)).finally(() => { running--; next(); });
    }
  };
  return (key, job) => {
    if (!waiting.has(key)) waiting.set(key, []);
    waiting.get(key).push(job);
    next();
  };
}
