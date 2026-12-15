import { useQuery } from "@tanstack/react-query";
import api from "./api";
import { whatsappNumber as fallbackWhatsapp } from "./store-info";

export interface StoreSettings {
  name: string;
  /** The shop shows book prices; off = «السعر عند الطلب» and a request list. */
  showPrices: boolean;
  /** Digits, international form (wa.me), or null. */
  whatsappNumber: string | null;
}

export const fetchStoreSettings = () => api.get<StoreSettings>("/store-info").then((r) => r.data);

/**
 * The shop's public settings. Until they arrive the storefront assumes
 * prices are hidden — the safe side: nothing shows a price by mistake.
 */
export function useStoreSettings() {
  const q = useQuery({ queryKey: ["store-info"], queryFn: fetchStoreSettings, staleTime: 5 * 60_000 });
  return {
    loaded: q.isSuccess,
    showPrices: q.data?.showPrices ?? false,
    /** Request mode: «قائمة الطلب», no totals. */
    requestMode: !(q.data?.showPrices ?? false),
    whatsapp: q.data?.whatsappNumber || fallbackWhatsapp,
  };
}

/** wa.me link with a prefilled message (URL-encoded). */
export function waLink(number: string, message: string) {
  return `https://wa.me/${number.replace(/\D/g, "")}?text=${encodeURIComponent(message)}`;
}
