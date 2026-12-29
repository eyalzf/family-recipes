export function baseName(name: string): string;
export function normalizeName(name: string): string;
export function matchKey(name: string, gf?: boolean): string;
export function ogItemName(name: string, purchaseQty?: number | null, purchaseUnit?: string): string;
export function ogNote(gf?: boolean): string;
export function similarity(a: string, b: string): number;
export function suggestCategory(name: string, categories: string[]): string | null;
export function resolveMatch(
  name: string, gf: boolean,
  catalog: { name: string; category?: string | null }[],
  categories: string[],
  locked: { ogName: string; category?: string | null } | null,
): { certain: boolean; source: string; ogName: string; category: string | null;
  candidates: { name: string; category: string | null }[];
  suggestedCategory: string | null };
