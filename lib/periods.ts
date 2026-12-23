export type PeriodPreset = "mes_atual" | "mes_passado" | "3m" | "6m" | "ano";

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  mes_atual: "Este mês",
  mes_passado: "Mês passado",
  "3m": "Últimos 3 meses",
  "6m": "Últimos 6 meses",
  ano: "Este ano",
};

export function monthKeysForPeriod(preset: PeriodPreset, base = new Date()): string[] {
  const keys: string[] = [];
  const push = (offset: number) => {
    const d = new Date(base.getFullYear(), base.getMonth() + offset, 1);
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };

  switch (preset) {
    case "mes_atual":
      push(0);
      break;
    case "mes_passado":
      push(-1);
      break;
    case "3m":
      push(-2); push(-1); push(0);
      break;
    case "6m":
      push(-5); push(-4); push(-3); push(-2); push(-1); push(0);
      break;
    case "ano":
      for (let m = 0; m <= base.getMonth(); m++) {
        const d = new Date(base.getFullYear(), m, 1);
        keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
      }
      break;
  }
  return keys;
}

export function monthKeyLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
}

/** Soma meses a uma chave `yyyy-MM` (vira o ano corretamente). */
export function shiftMonthKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}

/** "Janeiro de 2027" a partir de `2027-01`. */
export function monthKeyName(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  const value = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(new Date(y, m - 1, 1));
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Mês vindo da URL (`?mes=yyyy-MM`) ou null se inválido. */
export function parseMonthKey(value: string | undefined): string | null {
  return value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? value : null;
}
