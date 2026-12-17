// The `rel` filter: see index.js.
export function rel(target) {
  if (typeof target !== "string" || !target.startsWith("/")) return target;
  const pageUrl = this.page?.url || this.ctx?.page?.url || "/";
  // CloudFront serves the 404 page at whatever URL was missed, so a link
  // relative to /404.html breaks two segments down. It links root-absolute.
  if (pageUrl === "/404.html") return target;
  const depth = pageUrl.split("/").filter(Boolean).length;
  return (depth === 0 ? "./" : "../".repeat(depth)) + target.slice(1);
}
