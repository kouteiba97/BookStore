import type { CartLine } from "./cart";
import { listWord } from "./strings";

/**
 * The WhatsApp message for a list the customer has not sent yet: each title
 * × quantity with a link to its page, so the shop sees exactly which edition.
 * A sent request carries its number instead (built by the API).
 */
export function listMessage(lines: Pick<CartLine, "bookId" | "title" | "quantity">[], requestMode: boolean, origin = window.location.origin): string {
  return [
    listWord(requestMode, "waIntro"),
    "",
    ...lines.flatMap((l) => [`📚 ${l.title} × ${l.quantity}`, `${origin}/books/${l.bookId}`]),
    "",
    listWord(requestMode, "waAsk"),
  ].join("\n");
}
