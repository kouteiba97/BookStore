/**
 * A site address from an env var (ADMIN_URL, STOREFRONT_URL), ready to have a
 * path appended: trimmed, without trailing slashes or dots. A dot typed after
 * ".com" is valid DNS but breaks links — Telegram, for one, stops the link
 * there, so tapping it opens the home page instead of the order.
 */
export function siteBase(raw: string | null | undefined): string | undefined {
  const base = raw?.trim().replace(/[./]+$/, '');
  return base || undefined;
}
