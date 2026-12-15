import { t } from "@/lib/strings";
import { toPrice } from "@/lib/cart";
import type { Book } from "@/lib/types";

/** «السعر عند الطلب» — shown where a hidden price would be. */
export function PriceOnRequestBadge({ size = "sm" }: { size?: "sm" | "md" }) {
  return (
    <span
      className={`inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-gold-light/50 font-semibold text-[#7a5a12] ring-1 ring-gold/40 ${
        size === "md" ? "px-3 py-1 text-sm" : "px-2 py-0.5 text-[10.5px]"
      }`}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={size === "md" ? "h-4 w-4" : "h-3 w-3"} aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      {t("priceOnRequest")}
    </span>
  );
}

/**
 * A book's price, or the badge when the shop hides it. A book with no price
 * at all (while prices are shown) renders nothing, as it always did.
 */
export function BookPrice({ book, size = "card" }: { book: Pick<Book, "price" | "priceOnRequest">; size?: "card" | "page" }) {
  if (book.priceOnRequest) return <PriceOnRequestBadge size={size === "page" ? "md" : "sm"} />;
  const price = toPrice(book.price);
  if (price == null) return null;
  if (size === "page") {
    return (
      <div className="flex items-baseline gap-1">
        <span className="text-2xl font-bold text-primary">{price.toLocaleString("ar-DZ")}</span>
        <span className="text-sm font-semibold text-primary/80">دج</span>
      </div>
    );
  }
  return <span className="shrink-0 text-[12px] font-bold text-primary">{price.toLocaleString("ar-DZ")} دج</span>;
}
