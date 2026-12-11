// The page a Nexus URL names. A hash route (#/shadow, #/omega/setup/switches) names the page by its first segment;
// any other hash is a link inside a page (Omega's #setup/profile, the profile agent's Telegram link
// https://nexus.cryptophys.work/omega#setup/profile), so the path names the page (nexus.cryptophys.work/omega/ or /aether).
const first = (s: string) => s.split("/").filter(Boolean)[0] ?? "";

export function routeOf(hash: string, pathname: string): string {
  return hash.startsWith("#/") ? first(hash.slice(2)) : first(pathname);
}
