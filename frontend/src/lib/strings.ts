/**
 * Words of the "price on request" flow, in one place. The storefront is
 * Arabic today; the French column is ready for when a language switch is
 * added (nothing reads it yet). Keep both columns in step.
 *
 * Two vocabularies: the classic basket («السلة») when the shop shows prices,
 * and the request list («قائمة الطلب») when it does not.
 */

export type Lang = "ar" | "fr";
export const LANG: Lang = "ar";

const ar = {
  priceOnRequest: "السعر عند الطلب",
  // Request list (prices hidden)
  "request.name": "قائمة الطلب",
  "request.add": "أضف إلى قائمة الطلب",
  "request.addShort": "أضف للقائمة",
  "request.in": "في القائمة",
  "request.inAddAnother": "في القائمة — أضف نسخة",
  "request.added": "أُضيف إلى قائمة الطلب",
  "request.increased": "زدنا الكمية في القائمة",
  "request.full": "القائمة ممتلئة",
  "request.view": "عرض القائمة",
  "request.empty": "قائمة الطلب فارغة",
  "request.emptyHint": "أضف الكتب التي تريدها، ثم أرسل القائمة لنرسل لك السعر الإجمالي.",
  "request.title": "إرسال الطلب",
  "request.intro": "أرسل قائمتك، ونرسل لك السعر الإجمالي وتكلفة التوصيل. لا دفع الآن.",
  "request.next": "متابعة الطلب",
  "request.edit": "تعديل القائمة",
  "request.totalsNote": "نرسل لك السعر الإجمالي وتكلفة التوصيل بعد استلام طلبك.",
  "request.whatsapp": "أرسل القائمة عبر واتساب",
  "request.confirmBody": "سنتواصل معك قريبًا بالسعر الإجمالي وتكلفة التوصيل.",
  "request.confirmWhatsapp": "أرسل الطلب عبر واتساب",
  "request.waIntro": "السلام عليكم، أريد معرفة سعر هذه الكتب:",
  "request.waAsk": "أرجو إرسال السعر الإجمالي وتكلفة التوصيل. شكرًا.",
  // Basket (prices shown) — the wording the site always had
  "cart.name": "السلة",
  "cart.add": "أضف إلى السلة",
  "cart.addShort": "أضف للسلة",
  "cart.in": "في السلة",
  "cart.inAddAnother": "في السلة — أضف نسخة",
  "cart.added": "أُضيف إلى السلة",
  "cart.increased": "زدنا الكمية في السلة",
  "cart.full": "السلة ممتلئة",
  "cart.view": "عرض السلة",
  "cart.empty": "سلّتك فارغة",
  "cart.emptyHint": "أضف الكتب التي تريدها، ثم أرسلها في طلب واحد.",
  "cart.title": "إتمام الطلب",
  "cart.intro": "أرسل طلبك، ثم يتصل بك فريق المكتبة لتأكيده. لا دفع الآن.",
  "cart.next": "إتمام الطلب",
  "cart.edit": "تعديل السلة",
  "cart.whatsapp": "أرسل السلة عبر واتساب",
  "cart.waIntro": "السلام عليكم، أريد طلب هذه الكتب:",
  "cart.waAsk": "أرجو تأكيد التوفّر. شكرًا.",
};

const fr: Record<keyof typeof ar, string> = {
  priceOnRequest: "Prix sur demande",
  "request.name": "Liste de demande",
  "request.add": "Ajouter à la demande",
  "request.addShort": "Ajouter",
  "request.in": "Dans la liste",
  "request.inAddAnother": "Dans la liste — ajouter un exemplaire",
  "request.added": "Ajouté à la liste de demande",
  "request.increased": "Quantité augmentée",
  "request.full": "La liste est pleine",
  "request.view": "Voir la liste",
  "request.empty": "Votre liste de demande est vide",
  "request.emptyHint": "Ajoutez les livres souhaités, puis envoyez la liste : nous vous répondons avec le prix total.",
  "request.title": "Envoyer la demande",
  "request.intro": "Envoyez votre liste, nous vous répondons avec le prix total et les frais de livraison. Rien à payer maintenant.",
  "request.next": "Continuer",
  "request.edit": "Modifier la liste",
  "request.totalsNote": "Nous vous envoyons le prix total et les frais de livraison après réception de votre demande.",
  "request.whatsapp": "Envoyer la liste par WhatsApp",
  "request.confirmBody": "Nous vous contacterons très bientôt avec le prix total et les frais de livraison.",
  "request.confirmWhatsapp": "Envoyer la demande par WhatsApp",
  "request.waIntro": "Bonjour, je souhaite connaître le prix de ces livres :",
  "request.waAsk": "Merci de m'indiquer le prix total et les frais de livraison.",
  "cart.name": "Panier",
  "cart.add": "Ajouter au panier",
  "cart.addShort": "Ajouter",
  "cart.in": "Dans le panier",
  "cart.inAddAnother": "Dans le panier — ajouter un exemplaire",
  "cart.added": "Ajouté au panier",
  "cart.increased": "Quantité augmentée",
  "cart.full": "Le panier est plein",
  "cart.view": "Voir le panier",
  "cart.empty": "Votre panier est vide",
  "cart.emptyHint": "Ajoutez les livres souhaités, puis envoyez-les en une seule commande.",
  "cart.title": "Finaliser la commande",
  "cart.intro": "Envoyez votre commande, la librairie vous appelle pour la confirmer. Rien à payer maintenant.",
  "cart.next": "Finaliser la commande",
  "cart.edit": "Modifier le panier",
  "cart.whatsapp": "Envoyer le panier par WhatsApp",
  "cart.waIntro": "Bonjour, je souhaite commander ces livres :",
  "cart.waAsk": "Merci de confirmer la disponibilité.",
};

export const STRINGS = { ar, fr } as const;
export type StringKey = keyof typeof ar;

export function t(key: StringKey, lang: Lang = LANG): string {
  return STRINGS[lang][key];
}

type ListKey = "name" | "add" | "addShort" | "in" | "inAddAnother" | "added" | "increased" | "full" | "view" | "empty" | "emptyHint" | "title" | "intro" | "next" | "edit" | "whatsapp" | "waIntro" | "waAsk";

/** The basket's words: «قائمة الطلب» when prices are hidden, «السلة» otherwise. */
export function listWord(requestMode: boolean, key: ListKey, lang: Lang = LANG): string {
  return STRINGS[lang][`${requestMode ? "request" : "cart"}.${key}` as StringKey];
}
